// How long the page takes to be there; one that never is says how far it came.
async function there(js, until) {
  const from = Date.now(); try { await until("!!document.body?.dataset.view", 40000); } catch (e) { throw new Error(e.message + " " + await js("JSON.stringify([location.href.split('#')[0],document.readyState,document.body?.className,performance.getEntriesByType('resource').map(r=>[r.name.split('/').pop(),Math.round(r.startTime),Math.round(r.responseEnd)])])")); }
  if (Date.now() - from > 3000) console.log("ok the page was there, after " + Math.round((Date.now() - from) / 100) / 10 + " s");
}
module.exports = there;
