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
          resolve({ statusCode: res.statusCode, body: parsed });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Request timed out'));
    });

    req.on('error', reject);

    if (payload !== null) {
      req.write(payload);
    }
    req.end();
  });
}

async function checkHealth(options = {}) {
  try {
    const res = await requestJson({
      method: 'GET',
      pathname: '/health',
      timeoutMs: options.timeoutMs || 500,
      host: options.host || HOST,
      port: options.port || PORT,
    });
    return res.statusCode === 200;
  } catch {
    return false;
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

module.exports = {
  requestJson,
  checkHealth,
  postJson,
  waitForHealth,
};
