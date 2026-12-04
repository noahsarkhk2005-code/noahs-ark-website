"use strict";

// Same-origin proxy for the existing door scanner.
// The Apps Script page runs inside a cross-origin iframe whose allow list
// does not include camera, so getUserMedia fails there. This function only
// forwards scan, search, walk-in, and admit. GATE_EXEC_URL overrides the target.

var DEFAULT_EXEC =
  "https://script.google.com/macros/s/AKfycbznFVxuFqeU_ry2X2buyuDA4M0mHc2xomNrstb5Eaocnzhvf-K4g2hRDUD6oCGDJS9feg/exec";

var ACTIONS = { scan: 1, search: 1, walkin: 1, admit: 1 };
var DROP_KEYS = {
  payload: 1,
  qr: 1,
  qr_payload: 1,
  data: 1,
  hmac: 1,
  signature: 1,
  secret: 1,
  token: 1
};

function execUrl() {
  return process.env.GATE_EXEC_URL || DEFAULT_EXEC;
}

function responseHeaders() {
  return {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow"
  };
}

function send(status, obj) {
  return {
    statusCode: status,
    headers: responseHeaders(),
    body: JSON.stringify(obj)
  };
}

function bad(message) {
  return {
    color: "yellow",
    result: "BAD",
    result_title: "無效",
    message: message || "無效"
  };
}

function clip(value, max) {
  return String(value == null ? "" : value).trim().slice(0, max);
}

function strip(value) {
  if (Array.isArray(value)) return value.map(strip);
  if (!value || typeof value !== "object") return value;
  var out = {};
  Object.keys(value).forEach(function (key) {
    if (DROP_KEYS[key]) return;
    out[key] = strip(value[key]);
  });
  return out;
}

function allowedHost(hostname) {
  return hostname === "script.google.com" || hostname === "script.googleusercontent.com";
}

function forward(url, init, hops) {
  var target = new URL(url);
  if (!allowedHost(target.hostname) || hops > 4) {
    return Promise.reject(new Error("redirect"));
  }
  var opts = Object.assign({ redirect: "manual" }, init || {});
  if (typeof AbortSignal !== "undefined" && AbortSignal.timeout) {
    opts.signal = AbortSignal.timeout(20000);
  }
  return fetch(target.toString(), opts).then(function (res) {
    if (res.status < 300 || res.status >= 400) return res;
    var loc = res.headers.get("location");
    if (!loc) throw new Error("redirect");
    return forward(new URL(loc, target).toString(), { method: "GET" }, hops + 1);
  });
}

function readUpstream(res) {
  return res.text().then(function (text) {
    if (!text || text.length > 1500000) return bad("門口系統暫時沒有回應");
    var data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      return bad("門口系統暫時沒有回應");
    }
    if (!data || typeof data !== "object") return bad("門口系統暫時沒有回應");
    return strip(data);
  });
}

function buildForward(body) {
  var action = clip(body.action || "scan", 20);
  if (!ACTIONS[action]) return { error: "不支援的操作" };
  var by = clip(body.by || "門口", 40) || "門口";
  var forwardBody = { action: action, by: by };
  if (action === "scan") {
    forwardBody.payload = clip(body.payload, 4000);
    if (!forwardBody.payload) return { error: "掃不到 QR" };
  } else if (action === "search") {
    forwardBody.q = clip(body.q, 80);
    if (!forwardBody.q) return { error: "請輸入姓名、電話或票號" };
  } else if (action === "walkin") {
    forwardBody.name = clip(body.name, 80);
    forwardBody.phone = clip(body.phone, 40);
    if (!forwardBody.name) return { error: "請輸入姓名" };
  } else if (action === "admit") {
    forwardBody.ticket_id = clip(body.ticket_id, 80);
    if (!forwardBody.ticket_id) return { error: "沒有票號" };
  }
  return { forward: forwardBody };
}

function readEventBody(event) {
  var raw = event.body || "";
  if (event.isBase64Encoded) raw = Buffer.from(raw, "base64").toString("utf8");
  return raw;
}

exports.handler = async function (event) {
  try {
    if (!event || event.httpMethod === "OPTIONS") {
      return { statusCode: 204, headers: responseHeaders(), body: "" };
    }

    if (event.httpMethod === "GET") {
      var query = event.queryStringParameters || {};
      var fromQuery = buildForward({
        action: "scan",
        payload: query.payload || query.qr || "",
        by: query.by
      });
      if (fromQuery.error) return send(200, bad(fromQuery.error));
      var getUrl = execUrl()
        + "?payload=" + encodeURIComponent(fromQuery.forward.payload)
        + "&by=" + encodeURIComponent(fromQuery.forward.by);
      var got = await forward(getUrl, { method: "GET" }, 0);
      return send(200, await readUpstream(got));
    }

    if (event.httpMethod !== "POST") return send(405, bad("不支援的操作"));

    var raw = readEventBody(event);
    if (raw.length > 20000) return send(200, bad("無效"));
    var body;
    try {
      body = JSON.parse(raw || "{}");
    } catch (e) {
      return send(200, bad("無效"));
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) return send(200, bad("無效"));

    var built = buildForward(body);
    if (built.error) return send(200, bad(built.error));

    var posted = await forward(execUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(built.forward)
    }, 0);
    return send(200, await readUpstream(posted));
  } catch (err) {
    return send(200, bad("門口系統暫時沒有回應"));
  }
};
