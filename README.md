# Dart Cam

A free darts scoring web app for iPhone. Point the phone's camera at the board and it scores each dart automatically.

Open it at https://hihorek.github.io/Dart-cam/ in Safari, then use Share > Add to Home Screen.

## Files

- `index.html`: the page and its styles
- `app.js`: camera, board setup, detection loop and scoreboard
- `vision.js`: board maths, dart detection (finds where the dart enters the board using the camera geometry) and camera-shift correction (no DOM, testable in Node)
- `games.js`: the games (301/501/701, Cricket, Around the Clock, Shanghai, Killer, Bob's 27, High Score), their rules text and scoring
- `sw.js`: offline cache
- `tests/`: `node tests/test_vision.js`, `test_shift.js`, `test_games.js` and `test_pipeline.js [noise]` (whole frame sequences with phone-like noise and exposure changes; env `FLICKER`, `FLICKER_MODE=alt`, `BANDS`, `GAMMA`, `CLIP`, `FIELD`, `LIFT`, `SPOT`, `POS`, `FULLW`, `SHAKE`, `BUMP`, `DRIFT`, `BREATHE`, `ROLL`, `SS`, `BOUNCE` add light flicker, rolling light bands, tone and exposure changes, a constantly flickering spot, other camera positions, camera shake, knocks, slow drift, refocusing, turning, smoother rendering, a bounce-out before each dart) for the maths and rules. `test_turns.js [noise]` plays whole turns where a dart was missed, a change was taken for a dart, darts are pulled in two goes or one drops out, and checks the turn stays in step. Test clips carry the app's log inside the MP4 (a `free` box starting `DARTCAM-LOG`). `eval_tip.js [darts per camera]` measures tip accuracy on 3D-rendered darts (`sim3d.js`); env `APP=1` adds the app's blur and phone-like noise, `SHADOW=soft|off` changes the lighting, `DROOP=-25,15` sets how the darts sit (negative: flights higher than the point, as for many players), `FRONT=1` adds phones straight in front, `CAMS='[[x,y,z],...]'` tries other phone positions, `PORTRAIT=1` stands the phone upright, `TARGET='[x,y,z]'` sets where it points, `LOOK=dark` uses black darts and a black surround (black darts hide over the black segments), and `DARTS=silver` uses silver barrels with a dark point and black shafts and flights (like Igor's darts). `gen_sim_y4m.js` (env `NOISE`, `FLICKER`, `BANDS`, `SHAKE`, `BUMP`) + `cdp_setup.js` run the app in headless Chrome against a fake camera video; `cdp_ui.js` checks the game picker.

## Troubleshooting

In Settings, "Show what the camera sees changing" shows the close-up the detector works on (yellow: moving now, red: what changed at the last look) and a line of numbers. The picture is steadied before anything else (`Stabilizer` in `vision.js`: patches of the board are followed from the first frame and each frame is mapped back onto it), since a phone on a stand wobbles by fractions of a pixel and that alone used to look like movement; "shake" in the line of numbers is how far it had to move the picture. "Record test clip" saves 15 seconds of camera video plus a log of what the detector made of each frame (`dartcam-log-*.txt`, JSON), for replaying real camera footage through `vision.js`.
