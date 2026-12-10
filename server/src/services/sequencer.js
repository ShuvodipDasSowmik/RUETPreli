// Puts each night back in seq order (Problem Statement §6).
//  - an event is processed only when every lower seq has been processed or given up;
//  - a duplicate gets exactly the first answer (or waits for it if still pending);
//  - when the next seq is missing while later ones wait, it is given up after gap_timeout_ms;
//  - an event whose seq was already passed without it gets 409 STALE_SEQ.
const { processEvent } = require('./pipeline');

const errorResult = (status, code) => ({ status, body: { error: code } });
const INTERNAL_ERROR = errorResult(500, 'INTERNAL_ERROR');

const clearGapTimer = (session) => {
  if (session.gapTimer) {
    clearTimeout(session.gapTimer);
    session.gapTimer = null;
  }
};

// Gives up every missing seq below the lowest waiting one, then resumes.
const giveUpMissing = (session) => {
  session.gapTimer = null;
  if (session.draining || session.pending.size === 0 || session.pending.has(session.nextSeq)) {
    return;
  }
  session.nextSeq = Math.min(...session.pending.keys());
  drain(session); // eslint-disable-line no-use-before-define
};

const armGapTimer = (session) => {
  const waiting = session.pending.size > 0 && !session.pending.has(session.nextSeq);
  if (!waiting) {
    clearGapTimer(session);
  } else if (!session.gapTimer) {
    session.gapTimer = setTimeout(() => giveUpMissing(session), session.gapTimeoutMs);
  }
};

async function drain(session) {
  if (session.draining) return;
  session.draining = true;
  try {
    clearGapTimer(session);
    while (session.pending.has(session.nextSeq)) {
      const seq = session.nextSeq;
      const item = session.pending.get(seq);
      let result;
      try {
        result = await processEvent(session, item.event);
      } catch (err) {
        console.error(`Processing ${session.id}#${seq} failed`, err);
        result = INTERNAL_ERROR;
      }
      session.pending.delete(seq);
      session.responses.set(seq, { key: item.key, result });
      session.nextSeq = seq + 1;
      item.waiters.forEach((resolve) => resolve(result));
    }
  } finally {
    session.draining = false;
  }
  armGapTimer(session);
}

/**
 * Submits a validated event. Resolves with { status, body } once its turn has come.
 * @param {Session} session
 * @param {object} event
 * @param {string} key  canonical payload, for duplicate detection
 */
const submit = (session, event, key) => {
  session.touch();
  const { seq } = event;

  const answered = session.responses.get(seq);
  if (answered) {
    return Promise.resolve(answered.key === key
      ? answered.result
      : errorResult(409, 'PAYLOAD_MISMATCH'));
  }

  const waiting = session.pending.get(seq);
  if (waiting) {
    if (waiting.key !== key) return Promise.resolve(errorResult(409, 'PAYLOAD_MISMATCH'));
    return new Promise((resolve) => waiting.waiters.push(resolve));
  }

  if (seq < session.nextSeq) return Promise.resolve(errorResult(409, 'STALE_SEQ'));

  return new Promise((resolve) => {
    session.pending.set(seq, { event, key, waiters: [resolve] });
    if (seq === session.nextSeq) drain(session);
    else if (!session.draining) armGapTimer(session);
  });
};

module.exports = { submit };
