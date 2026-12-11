// The harness panel's own relay: the frame inside the iframe reports its title
// and keyboard chords two ways, and this half travels by postMessage. A file,
// never an inline <script>: the panel's CSP admits this origin's scripts only.
(function () {
  const api = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : null;
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (api && d && (typeof d.dshEmbedTitle === 'string' || typeof d.dshKey === 'string')) api.postMessage(d);
  });
})();
