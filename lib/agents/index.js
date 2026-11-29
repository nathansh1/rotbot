'use strict';

const claude = require('./claude');
const gemini = require('./gemini');
const codex = require('./codex');
const cursor = require('./cursor');
const opencode = require('./opencode');

const AGENTS = [claude, gemini, codex, cursor, opencode];
const AGENT_MAP = new Map(AGENTS.map((agent) => [agent.id, agent]));
const AGENT_IDS = AGENTS.map((agent) => agent.id);

function getAgent(id) {
  const normalized = String(id || '').trim().toLowerCase();
  const agent = AGENT_MAP.get(normalized);
  if (!agent) {
    throw new Error(
      `Unknown agent "${id}". Supported agents: ${AGENT_IDS.join(', ')}.`
    );
  }
  return agent;
}

function detectInstalledAgents() {
  return AGENTS.filter((agent) => agent.isDetected()).map((agent) => agent.id);
}

function getConfiguredAgents() {
  return AGENTS.filter((agent) => agent.isInstalled()).map((agent) => agent.id);
}

function getUnconfiguredDetectedAgents() {
  return AGENTS.filter((agent) => agent.isDetected() && !agent.isInstalled()).map(
    (agent) => agent.id
  );
}

function resolveTargetAgents({ agents = [], all = false, fallback = ['claude'] } = {}) {
  if (all) {
    return [...AGENT_IDS];
  }

  if (agents.length > 0) {
    const unique = [];
    for (const raw of agents) {
      const agent = getAgent(raw);
      if (!unique.includes(agent.id)) {
        unique.push(agent.id);
      }
    }
    return unique;
  }

  const detected = detectInstalledAgents();
  return detected.length > 0 ? detected : [...fallback];
}

function installAgents(ids) {
  return ids.map((id) => getAgent(id).install());
}

function uninstallAgents(ids) {
  return ids.map((id) => getAgent(id).uninstall());
}

module.exports = {
  AGENTS,
  AGENT_IDS,
  getAgent,
  detectInstalledAgents,
  getConfiguredAgents,
  getUnconfiguredDetectedAgents,
  resolveTargetAgents,
  installAgents,
  uninstallAgents,
};
