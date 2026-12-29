// Writes the microphone of the WebSocket callers to files, for the callers that are not JavaScript.
import fs from 'node:fs';
import { inWork } from '../work.mjs';
import { microphone } from '../callers/speech.mjs';

const { pcm, askFrames } = microphone();
fs.writeFileSync(inWork('agent/sound/mic.pcm'), pcm);
fs.writeFileSync(inWork('agent/sound/ask_frames.txt'), String(askFrames));
