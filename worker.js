/* Analysis worker: receives microphone blocks, posts tuner events. */
importScripts('dsp.js');
let analyser = null;
self.onmessage = ({ data }) => {
  if (data.type === 'init') { analyser = new self.TunerDSP.Analyser(data.sampleRate); analyser.setTargets(data.targets); }
  else if (data.type === 'targets' && analyser) analyser.setTargets(data.targets);
  else if (data.type === 'audio' && analyser) { const ev = analyser.push(data.samples); if (ev.length) self.postMessage(ev); }
};
