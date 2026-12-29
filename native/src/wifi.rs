//! Asks Windows to favour this traffic. Everything here is temporary: Windows undoes it when the
//! handles are closed or the program ends. Loaded at run time, as some editions lack these parts.
use std::ffi::c_void;
use std::net::SocketAddr;
use windows::Win32::System::LibraryLoader::{GetProcAddress, LOAD_LIBRARY_SEARCH_SYSTEM32, LoadLibraryExW};
use windows::core::{GUID, PCSTR, PCWSTR, s, w};

unsafe fn find<T: Copy>(library: PCWSTR, name: PCSTR) -> Option<T> {
    unsafe {
        let module = LoadLibraryExW(library, None, LOAD_LIBRARY_SEARCH_SYSTEM32).ok()?;
        let f = GetProcAddress(module, name)?;
        assert_eq!(size_of::<T>(), size_of_val(&f));
        Some(std::mem::transmute_copy(&f))
    }
}

/// While alive, the Wi-Fi card does not leave its channel to look for other networks, which
/// otherwise stops all traffic for a few hundred milliseconds every minute or so.
pub struct Steady(isize);

impl Steady {
    pub fn new() -> Option<Steady> {
        type Open = unsafe extern "system" fn(u32, *const c_void, *mut u32, *mut isize) -> u32;
        type List = unsafe extern "system" fn(isize, *const c_void, *mut *mut u8) -> u32;
        type Set = unsafe extern "system" fn(isize, *const GUID, u32, u32, *const c_void, *const c_void) -> u32;
        type Free = unsafe extern "system" fn(*mut u8);
        const LIB: PCWSTR = w!("wlanapi.dll");
        const ENTRY: usize = 16 + 512 + 4; // WLAN_INTERFACE_INFO
        unsafe {
            let (open, list, set, free): (Open, List, Set, Free) =
                (find(LIB, s!("WlanOpenHandle"))?, find(LIB, s!("WlanEnumInterfaces"))?, find(LIB, s!("WlanSetInterface"))?, find(LIB, s!("WlanFreeMemory"))?);
            let (mut version, mut handle, mut all) = (0, 0, std::ptr::null_mut());
            if open(2, std::ptr::null(), &mut version, &mut handle) != 0 {
                return None;
            }
            let steady = Steady(handle);
            if list(handle, std::ptr::null(), &mut all) != 0 {
                return None;
            }
            let count = *(all as *const u32) as usize;
            for i in 0..count {
                let id = (all.add(8 + i * ENTRY) as *const GUID).read_unaligned();
                let (yes, no) = (1u32, 0u32);
                // wlan_intf_opcode_background_scan_enabled = 2, wlan_intf_opcode_media_streaming_mode = 3
                let scan = set(handle, &id, 2, 4, &no as *const _ as _, std::ptr::null());
                let media = set(handle, &id, 3, 4, &yes as *const _ as _, std::ptr::null());
                crate::log::line(&format!("wifi: background scan off {}, streaming mode {}", scan == 0, media == 0));
            }
            free(all);
            (count > 0).then_some(steady)
        }
    }
}

impl Drop for Steady {
    fn drop(&mut self) {
        type Close = unsafe extern "system" fn(isize, *const c_void) -> u32;
        unsafe {
            if let Some(close) = find::<Close>(w!("wlanapi.dll"), s!("WlanCloseHandle")) {
                close(self.0, std::ptr::null());
            }
        }
    }
}

/// Marks what a socket sends to one address as video, which Wi-Fi and many routers send first.
pub struct Priority(isize);

impl Priority {
    pub fn new(socket: &impl std::os::windows::io::AsRawSocket, to: SocketAddr) -> Option<Priority> {
        type Create = unsafe extern "system" fn(*const [u16; 2], *mut isize) -> i32;
        type Add = unsafe extern "system" fn(isize, usize, *const c_void, i32, u32, *mut u32) -> i32;
        unsafe {
            let (create, add): (Create, Add) = (find(w!("qwave.dll"), s!("QOSCreateHandle"))?, find(w!("qwave.dll"), s!("QOSAddSocketToFlow"))?);
            let mut handle = 0;
            if create(&[1, 0], &mut handle) == 0 {
                return None;
            }
            let priority = Priority(handle);
            let address = raw_address(to);
            let mut flow = 0;
            // QOSTrafficTypeAudioVideo = 3, QOS_NON_ADAPTIVE_FLOW = 2
            let ok = add(handle, socket.as_raw_socket() as usize, address.as_ptr() as _, 3, 2, &mut flow) != 0;
            crate::log::line(&format!("network priority: {}", if ok { "on".into() } else { format!("{:?}", windows::core::Error::from_thread().code()) }));
            ok.then_some(priority)
        }
    }
}

impl Drop for Priority {
    fn drop(&mut self) {
        type Close = unsafe extern "system" fn(isize) -> i32;
        unsafe {
            if let Some(close) = find::<Close>(w!("qwave.dll"), s!("QOSCloseHandle")) {
                close(self.0);
            }
        }
    }
}

/// The address as Windows' SOCKADDR_IN or SOCKADDR_IN6.
fn raw_address(a: SocketAddr) -> [u8; 28] {
    let mut out = [0u8; 28];
    out[2..4].copy_from_slice(&a.port().to_be_bytes());
    match a {
        SocketAddr::V4(v) => {
            out[0] = 2;
            out[4..8].copy_from_slice(&v.ip().octets());
        }
        SocketAddr::V6(v) => {
            out[0] = 23;
            out[8..24].copy_from_slice(&v.ip().octets());
            out[24..28].copy_from_slice(&v.scope_id().to_ne_bytes());
        }
    }
    out
}

#[cfg(test)]
mod test {
    #[test]
    fn windows_accepts_it() {
        let socket = std::net::UdpSocket::bind("0.0.0.0:0").unwrap();
        assert!(super::Priority::new(&socket, "192.0.2.1:9".parse().unwrap()).is_some());
        drop(super::Steady::new()); // not every computer has Wi-Fi
    }
}
