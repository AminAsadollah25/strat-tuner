/* Each recording or tuning change starts a fresh stream. */
importScripts('dsp.js' + self.location.search, 'listening.js' + self.location.search);
let analyser, session;
self.onmessage = ({ data }) => {
  if (data.type === 'init') {
    session = data.session;
    if(data.mode==='free' || data.mode==='practice') {
      analyser = new Listening.Listener(data.sampleRate,data.a4);
    } else {
      analyser = new TunerDSP.Analyser(data.sampleRate);
      analyser.setTargets(data.targets);
    }
  } else if (data.type === 'audio' && analyser) {
    const events = analyser.push(data.samples);
    if (events.length) self.postMessage({ session, events });
  }
};
