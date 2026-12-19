/**
 * Token Rate Bubble — main-process entry.
 *
 * Everything this plugin does happens in its renderer module
 * (`renderer/rate.mjs`): it watches the chat transcript in the window it is
 * already part of and estimates the generation speed from how fast the
 * rendered answer text grows. Nothing needs the main process — no settings,
 * no commands, no network — so this file only exists because the manifest
 * schema requires a main entry.
 */

async function onLoad() {}

async function onUnload() {}

module.exports = { onLoad, onUnload };
