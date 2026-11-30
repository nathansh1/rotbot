'use strict';

const http = require('http');
const { HOST, PORT } = require('./constants');

function requestJson({
  method = 'GET',
  pathname = '/health',
  body = null,
  host = HOST,
  port = PORT,
  timeoutMs = 1500,
}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const resolveOnce = (value) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    const rejectOnce = (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    };

    const payload = body === null ? null : JSON.stringify(body);
    const headers = {};
    if (payload !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = http.request(
      {
        hostname: host,
        port,
        path: pathname,
        method,
        headers,
        timeout: timeoutMs,
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          let parsed = null;
          if (data) {
            try {
              parsed = JSON.parse(data);
            } catch {
              parsed = data;
            }
          }
          resolveOnce({ statusCode: res.statusCode, body: parsed });
        });
        res.on('error', rejectOnce);
        res.on('close', () => {
          if (!res.complete) {
            rejectOnce(new Error('Response aborted before completion'));
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Request timed out'));
    });

    req.on('error', rejectOnce);

    if (payload !== null) {
      req.write(payload);
    }
    req.end();
  });
}

async function getHealth(options = {}) {
  try {
    const res = await requestJson({
      method: 'GET',
      pathname: '/health',
      timeoutMs: options.timeoutMs || 500,
      host: options.host || HOST,
      port: options.port || PORT,
    });
    if (res.statusCode === 200 && res.body && typeof res.body === 'object') {
      return res.body;
    }
    return null;
  } catch {
    return null;
  }
}

async function checkHealth(options = {}) {
  const health = await getHealth(options);
  return Boolean(health && health.ok !== false);
}

async function getLiveStats(options = {}) {
  try {
    const res = await requestJson({
      method: 'GET',
      pathname: '/stats',
      timeoutMs: options.timeoutMs || 400,
      host: options.host || HOST,
      port: options.port || PORT,
    });
    if (res.statusCode === 200 && res.body && typeof res.body === 'object') {
      return res.body.liveTurn || null;
    }
    return null;
  } catch {
    return null;
  }
}

async function postJson(pathname, body = {}, options = {}) {
  return requestJson({
    method: 'POST',
    pathname,
    body,
    timeoutMs: options.timeoutMs || 1500,
    host: options.host || HOST,
    port: options.port || PORT,
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHealth({
  maxWaitMs = 5000,
  intervalMs = 150,
  host = HOST,
  port = PORT,
} = {}) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    if (await checkHealth({ host, port, timeoutMs: 300 })) {
      return true;
    }
    await delay(intervalMs);
  }
  return false;
}

async function waitForShutdown({
  maxWaitMs = 3000,
  intervalMs = 50,
  host = HOST,
  port = PORT,
} = {}) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    if (!(await checkHealth({ host, port, timeoutMs: 250 }))) {
      return true;
    }
    await delay(intervalMs);
  }
  return !(await checkHealth({ host, port, timeoutMs: 250 }));
}

module.exports = {
  requestJson,
  getHealth,
  checkHealth,
  getLiveStats,
  postJson,
  waitForHealth,
  waitForShutdown,
};
