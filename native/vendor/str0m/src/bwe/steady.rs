//! FunCord addition: what the connection has recently been proven to carry.
//!
//! The stock estimator reacts to every change in delay within milliseconds, as a video call needs.
//! Wi-Fi jitter then looks like congestion and costs a third of the bitrate for many seconds. The
//! viewer here waits about a second, so only a queue that does not empty for a whole second counts.
use std::collections::VecDeque;
use std::time::{Duration, Instant};

use crate::rtp_::TwccSendRecord;

const SLOT: Duration = Duration::from_millis(500);
/// A queue that never gets shorter than this is standing.
const STANDING: f64 = 0.08;
/// More loss than this comes from a full queue rather than from the air.
const HEAVY_LOSS: f64 = 0.10;
/// Beyond this it is an outage, which says nothing about the rate.
const OUTAGE: f64 = 0.5;

#[derive(Debug, Clone, Copy)]
struct Slot {
    began: Instant,
    bits: f64,
    count: u32,
    lost: u32,
    /// Most packets lost in one go.
    gap: u32,
    delay: f64,
    sent: Option<(Instant, Instant)>,
    received: Option<(Instant, Instant)>,
}

impl Slot {
    fn new(began: Instant) -> Slot {
        Slot { began, bits: 0.0, count: 0, lost: 0, gap: 0, delay: f64::MAX, sent: None, received: None }
    }
}

fn widen(range: &mut Option<(Instant, Instant)>, (a, b): (Instant, Instant)) {
    *range = Some(range.map_or((a, b), |(x, y)| (x.min(a), y.max(b))));
}

#[derive(Debug, Default)]
pub(crate) struct Steady {
    slot: Option<Slot>,
    previous: Option<Slot>,
    /// Shortest delays of the last half minute: the empty connection.
    delays: VecDeque<f64>,
    proven: f64,
    /// The rate at which a queue last built up, and when.
    limit: Option<(f64, Instant)>,
    /// Best rate of the last minute or so, to find back quickly after a hiccup.
    peak: f64,
    outages: u32,
    /// Packets lost in a row up to now.
    run: u32,
    now: Option<Instant>,
    /// Steps taken down since reports stopped coming.
    blind: i32,
}

impl Steady {
    pub fn update(&mut self, records: &[&TwccSendRecord], now: Instant, desired: f64) {
        self.now = Some(now);
        self.blind = 0;
        let slot = self.slot.get_or_insert_with(|| Slot::new(now));
        for r in records {
            slot.count += 1;
            let sent = r.local_send_time();
            let Some(received) = r.remote_recv_time() else {
                slot.lost += 1;
                self.run += 1;
                slot.gap = slot.gap.max(self.run);
                continue;
            };
            self.run = 0;
            slot.bits += r.size() as f64 * 8.0;
            widen(&mut slot.sent, (sent, sent));
            widen(&mut slot.received, (received, received));
            let delay = received.saturating_duration_since(sent).as_secs_f64() - sent.saturating_duration_since(received).as_secs_f64();
            slot.delay = slot.delay.min(delay);
        }
        if now.saturating_duration_since(slot.began) < SLOT {
            return;
        }
        let done = *slot;
        self.slot = Some(Slot::new(now));
        let Some(before) = self.previous.replace(done) else { return };
        let mut both = done;
        both.bits += before.bits;
        both.count += before.count;
        both.lost += before.lost;
        both.gap = both.gap.max(before.gap);
        both.delay = both.delay.min(before.delay);
        if let Some(r) = before.sent {
            widen(&mut both.sent, r);
        }
        if let Some(r) = before.received {
            widen(&mut both.received, r);
        }
        self.judge(both, now, desired);
    }

    fn judge(&mut self, w: Slot, now: Instant, desired: f64) {
        let (Some(sent), Some(received)) = (w.sent, w.received) else { return };
        if w.count < 20 {
            return;
        }
        self.delays.push_back(w.delay);
        if self.delays.len() > 60 {
            self.delays.pop_front();
        }
        let empty = self.delays.iter().copied().fold(f64::MAX, f64::min);
        let loss = w.lost as f64 / w.count as f64;
        // A full queue drops packets here and there; Wi-Fi that goes away drops everything for a while.
        let outage = loss > OUTAGE || (loss > HEAVY_LOSS && w.gap >= 30 && w.gap * 2 > w.lost);
        self.outages = if outage { self.outages + 1 } else { 0 };
        if outage && self.outages < 6 {
            return;
        }
        let span = (sent.1 - sent.0).max(received.1 - received.0).as_secs_f64();
        if span < 0.4 {
            return;
        }
        let rate = w.bits / span;
        if w.delay - empty > STANDING || loss > HEAVY_LOSS {
            // Only a sender that was filling the connection learns its limit from this.
            if self.proven == 0.0 || rate > self.proven * 0.5 || loss > HEAVY_LOSS {
                // A computer that stood still for a moment looks like a collapse: go down in steps.
                self.proven = (rate * 0.9).max(self.proven * 0.7);
                self.limit = Some((rate.max(self.proven), now));
            }
            return;
        }
        let limit = self.limit.map_or(f64::MAX, |(l, _)| l * 0.93);
        if rate > self.proven * 0.7 && w.delay - empty < STANDING / 2.0 {
            // Back up to just under the known limit quickly, then feel for more slowly.
            self.proven *= if self.limit.is_none() {
                1.2 // nothing has held it back yet
            } else if self.proven < self.peak * 0.75 {
                1.15
            } else if self.proven < limit {
                1.02
            } else {
                1.003
            };
        }
        self.proven = self.proven.max(rate * 0.97).min(desired.max(1e6));
        self.peak = (self.peak * 0.995).max(self.proven);
    }

    /// Packets sent into the dark make a jam worse: without reports, slow down more and more.
    pub fn tick(&mut self, now: Instant) -> bool {
        let Some(last) = self.now else { return false };
        let steps = (now.saturating_duration_since(last).as_millis() as i32 - 1000) / 250;
        let steps = steps.clamp(0, 12);
        std::mem::replace(&mut self.blind, steps) != steps
    }

    pub fn combine(&self, stock: f64) -> f64 {
        (self.known(stock) * 0.8f64.powi(self.blind)).max(300_000.0)
    }

    fn known(&self, stock: f64) -> f64 {
        let best = stock.max(self.proven);
        match (self.limit, self.now) {
            (Some((limit, at)), Some(now)) if now.saturating_duration_since(at) < Duration::from_secs(15) => best.min((limit * 0.95).max(self.proven)),
            _ => best,
        }
    }
}
