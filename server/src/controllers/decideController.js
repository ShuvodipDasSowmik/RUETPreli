// POST /decide: parse → validate → sequence → respond (Problem Statement §5, §8).
const sessionStore = require('../models/sessionStore');
const { validateEvent, isPlainObject } = require('../services/validator');
const sequencer = require('../services/sequencer');
const canonicalJson = require('../utils/canonicalJson');

const sendError = (res, status, code) => res.status(status).json({ error: code });

const parseBody = (raw) => {
  if (typeof raw !== 'string' || raw.trim() === '') return undefined;
  try {
    const value = JSON.parse(raw);
    return isPlainObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

// Duplicate deliveries must carry the same payload; received_at is network noise.
const payloadKey = (event) => {
  const { received_at: _ignored, ...payload } = event;
  return canonicalJson(payload);
};

const decide = async (req, res) => {
  const event = parseBody(req.body);
  if (!event) return sendError(res, 400, 'MALFORMED_JSON');

  const errorCode = validateEvent(event, sessionStore.find);
  if (errorCode) return sendError(res, 400, errorCode);

  let session = sessionStore.find(event.session_id);
  if (!session) session = sessionStore.create(event.session_id, event.config); // SESSION_START

  const { status, body } = await sequencer.submit(session, event, payloadKey(event));
  return res.status(status).json(body);
};

module.exports = { decide };
