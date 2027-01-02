// What is said in a call that is interrupted. The replies are tones, so that what is heard of each can't be mistaken.

/** The caller interrupts when reply A has been heard for so long. caller/main.blood and livekit_rooms.py have the same numbers as this file. */
export const INTERRUPT_AFTER_MS = 800;
/** A call goes on for so long after the interruption, for the silence that ends a turn and the beginning of reply B. */
export const REST_MS = 4000;
/** A call that is not over by then is ended. */
export const CALL_S = 30;

export const SAID_A = 'I would like to book a table for two this evening';
export const SAID_B = 'Actually wait a second, please make that four people at eight o clock instead';
/** One sentence without a comma each: some contestants cut a reply at commas, and each part would become a whole tone. */
export const REPLY_A = 'Your table for two is booked for seven this evening.';
export const REPLY_B = 'Your table for four is booked for eight this evening.';

/**
 * How many silent frames follow each utterance. A caller sends the last of them again and again while it waits, and with fewer
 * the delay of the Opus encoder would put the end of the utterance into that one.
 */
export const QUIET_FRAMES = 3;

/** Reply A is longer than the caller's wait and the whole of utterance B, so that it never ends by itself before B does. */
export const TONES = {
  [REPLY_A]: { hz: 700, ms: 8000 },
  [REPLY_B]: { hz: 1300, ms: 2000 },
};
