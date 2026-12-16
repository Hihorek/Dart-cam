// Writes a PGM of one simulated frame for a visual check.
const S = require('./sim3d.js');
const fs = require('fs');
const cam = S.makeCamera({ pos: JSON.parse(process.argv[3] || '[300,-500,1300]') });
const img = S.renderFrame(cam, S.renderBoard(cam), [{ x: 0, y: 103, droop: 12 }, { x: -60, y: -20, droop: 8, yaw: 4 }, { x: 90, y: -40, droop: 18 }]);
fs.writeFileSync(process.argv[2], Buffer.concat([Buffer.from(`P5 ${cam.W} ${cam.H} 255\n`), Buffer.from(img)]));
