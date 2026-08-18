#!/usr/bin/env node
// Installs the Agent Skills bundled in this repo (currently just `spawn-agent`)
// into a target project's .claude/skills and/or .opencode/skills directory.
// Neither Claude Code nor opencode load Agent Plugins natively yet, so both
// expect a plain <hostdir>/skills/<name>/SKILL.md tree; this just wires that
// up (by symlink, or by copy with --copy) pointing back at this repo.

import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, symlinkSync, cpSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = dirname(fileURLToPath(import.meta.url));
const SKILLS_DIR = join(REPO_ROOT, 'skills');
const HOST_DIRS = { claude: '.claude', opencode: '.opencode' };

function printHelp() {
  console.log(`Usage: node install.mjs [options]

Installs this repo's Agent Skills into a target project's .claude and/or
.opencode skills directory (neither host loads Agent Plugins natively).

Options:
  --target <path>   Project to install into (default: current directory)
  --claude          Install into .claude/skills
  --opencode        Install into .opencode/skills
  --all             Install into both
                     (default when neither flag is passed and both
                     .claude and .opencode are auto-detected under --target)
  --skill <name>    Install only this skill (repeatable). Default: all
                     skills under skills/
  --copy            Copy files instead of symlinking (use when symlinks
                     aren't available, e.g. some Windows setups)
  --force           Overwrite an existing skill directory/symlink at the
                     destination
  -h, --help        Show this help
`);
}

function parseArgs(argv) {
  const opts = { target: process.cwd(), hosts: [], copy: false, force: false, skills: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case '--target':
        opts.target = argv[++i];
        break;
      case '--claude':
        opts.hosts.push('claude');
        break;
      case '--opencode':
        opts.hosts.push('opencode');
        break;
      case '--all':
        opts.hosts.push('claude', 'opencode');
        break;
      case '--copy':
        opts.copy = true;
        break;
      case '--force':
        opts.force = true;
        break;
      case '--skill':
        opts.skills.push(argv[++i]);
        break;
      case '-h':
      case '--help':
        printHelp();
        process.exit(0);
        break;
      default:
        console.error(`Unknown argument: ${arg}\n`);
        printHelp();
        process.exit(1);
    }
  }
  opts.hosts = [...new Set(opts.hosts)];
  return opts;
}

function pathExists(p) {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

function detectHosts(target) {
  return Object.entries(HOST_DIRS)
    .filter(([, dir]) => existsSync(join(target, dir)))
    .map(([host]) => host);
}

function listSkills() {
  return readdirSync(SKILLS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}

function installOne(host, skill, target, opts) {
  const destDir = join(target, HOST_DIRS[host], 'skills');
  const dest = join(destDir, skill);
  const src = join(SKILLS_DIR, skill);

  if (!existsSync(src)) {
    throw new Error(`No such skill: ${skill} (looked in ${src})`);
  }

  mkdirSync(destDir, { recursive: true });

  if (pathExists(dest)) {
    if (!opts.force) {
      console.log(`skip    ${dest} (already exists, pass --force to overwrite)`);
      return;
    }
    rmSync(dest, { recursive: true, force: true });
  }

  if (opts.copy) {
    cpSync(src, dest, { recursive: true });
    console.log(`copied  ${dest}`);
  } else {
    // Resolve real paths before computing the relative link target: on
    // macOS /tmp (and other common ancestors) is itself a symlink, and a
    // relative path computed against the un-resolved target directory
    // points at the wrong place once the symlink is walked.
    const relSrc = relative(realpathSync(destDir), realpathSync(src));
    symlinkSync(relSrc, dest, 'dir');
    console.log(`linked  ${dest} -> ${relSrc}`);
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const target = resolve(opts.target);

  if (!existsSync(target)) {
    console.error(`Target does not exist: ${target}`);
    process.exit(1);
  }

  let hosts = opts.hosts;
  if (hosts.length === 0) {
    hosts = detectHosts(target);
    if (hosts.length === 0) {
      console.error(
        `No --claude/--opencode/--all given, and neither .claude nor .opencode ` +
        `was found under ${target}. Pass --claude, --opencode, or --all explicitly.`,
      );
      process.exit(1);
    }
    console.log(`Auto-detected host(s): ${hosts.join(', ')}`);
  }

  const skills = opts.skills.length > 0 ? opts.skills : listSkills();

  for (const host of hosts) {
    for (const skill of skills) {
      installOne(host, skill, target, opts);
    }
  }
}

main();
