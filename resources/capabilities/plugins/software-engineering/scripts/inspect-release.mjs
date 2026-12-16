import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, link, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

// Run by the conversation CLI with its usual permissions. Never start the inspected application.
const execute = promisify(execFile);
const pinnedPackage = 'rea-agents@6.5.0';
const stopped = new AbortController();
process.once('SIGTERM', () => stopped.abort());
process.once('SIGINT', () => stopped.abort());
const english = process.argv.includes('--en');
const message = (zh, en) => english ? en : zh;
async function launcher(name) {
  const windows = process.platform === 'win32';
  for (const directory of (process.env.PATH ?? '').split(path.delimiter).filter(p => path.isAbsolute(p))) {
    const candidates = windows
      ? [path.join(directory, name + '.exe'), path.join(directory, 'node_modules', ...(name === 'rea' ? ['rea-agents', 'scripts', 'rea.mjs'] : ['npm', 'bin', 'npm-cli.js']))]
      : [path.join(directory, name)];
    for (const candidate of candidates) {
      try {
        const file = await realpath(candidate);
        if (/\.(mjs|cjs|js)$/i.test(file)) return [process.execPath, file];
        await access(file, constants.X_OK);
        return [file];
      } catch (error) {
        if (!['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) throw error;
      }
    }
  }
}

function reaArguments(source, action, selector) {
  if (action === 'inspect') return ['inspect-artifact', source];
  if (!selector?.trim() || selector.length > 500 || /[\x00-\x1f]/.test(selector))
    throw Error(message('请选择要查找的名称、文字或函数地址。', 'Supply a name, text or function address.'));
  if (action === 'functions' || action === 'strings')
    return ['search', source, '--kind', action === 'functions' ? 'procedures' : 'strings', '--mode', 'literal', '--pattern=' + selector];
  if (action === 'references') return ['xrefs', source, '--address=' + selector];
  if (action === 'decompile') return ['decompile', source, '--procedure=' + selector];
  throw Error(message('无法识别这项分析操作。', 'Unknown release analysis operation.'));
}

function parsedOutput(value) {
  try { return JSON.parse(value); } catch { return undefined; }
}

async function resolveRea(options) {
  const installed = await launcher('rea');
  async function probe(command) {
    if (!command) return;
    try {
      const {stdout} = await execute(command[0], [...command.slice(1), '--version'], {...options, timeout: 12000});
      const version = stdout.trim();
      if (/^\d+\.\d+\.\d+\b/.test(version)) return {command, version};
    } catch {
      stopped.signal.throwIfAborted();
    }
  }
  const direct = await probe(installed);
  if (direct) return direct;
  const managed = process.env.SELFME_REA_ENTRY;
  if (managed) {
    const privateTool = await probe([process.execPath, managed]);
    if (privateTool) return privateTool;
  }
  const npm = await launcher('npm');
  // An already prepared npm command is usable. Any new installation belongs to the consent flow.
  if (npm) return probe([...npm, 'exec', '--offline', '--yes=false', '--package=' + pinnedPackage, '--', 'rea']);
}

function upstreamFailure(result) {
  const candidates = result?.details?.candidate_ids;
  const rejected = result?.details?.rejections ?? [];
  // A missing function, unsupported file or incomplete analysis is not an installation request.
  if (result?.code === 'provider_unavailable' && Array.isArray(candidates) && candidates.includes('ghidra') &&
      rejected.some(r => r.provider_id === 'ghidra' && ['not_configured','provider_unavailable','executable_missing','runtime_missing','unsupported_version','java_unavailable'].includes(r.code)))
    return Object.assign(Error(message('还需要适用于这个程序的反编译引擎。', 'A compatible decompiler is required for this program.')), { exit: 69 });
  const reason = result?.message ?? result?.error;
  return Error((english ? 'REA could not complete the analysis' : 'REA 未能完成这项分析') +
    (typeof reason === 'string' ? ' · ' + reason.slice(0, 500) : ''));
}

async function inspect() {
  const [artifact, output, ...flags] = process.argv.slice(2);
  if (!artifact || !output) throw Error('Usage: node inspect-release.mjs <file> <new-evidence.json|-> [--action inspect|functions|strings|references|decompile] [--select name-or-address] [--en]');
  const option = name => flags.includes(name) ? flags[flags.indexOf(name) + 1] : undefined;
  const action = option('--action') ?? 'inspect';
  const source = await realpath(artifact), destination = output === '-' ? null : path.resolve(output);
  const args = reaArguments(source, action, option('--select'));
  const scratch = await mkdtemp(path.join(tmpdir(), 'selfme-release-'));
  let staging;
  try {
    const options = {cwd: scratch, windowsHide: true, signal:stopped.signal, timeout: 240000, maxBuffer: 24 * 1024 * 1024, encoding: 'utf8'};
    const resolved = await resolveRea(options);
    if (!resolved) throw Object.assign(Error(message('本机未找到可用的 REA。可在当前对话中安装分析工具并继续。', 'REA is unavailable. Install the analysis tool in this conversation to continue.')), {exit: 78});
    const {command, version} = resolved;
    let result;
    try {
      const {stdout} = await execute(command[0], [...command.slice(1), ...args, '--format', 'json'], options);
      result = parsedOutput(stdout);
    } catch (error) {
      const detail = parsedOutput(error.stderr) ?? parsedOutput(error.stdout);
      if (detail) throw upstreamFailure(detail);
      throw Error(message('REA 执行失败或超时，请核对文件、函数和本机引擎。', 'REA failed or timed out. Check the file, function and local engine.'));
    }
    if (!result || result.error || result.code) throw upstreamFailure(result);
    if (!result.evidence_id || !result.subject?.digest?.sha256 || result.normalized_result == null)
      throw Error(message('REA 未返回可核对的软件标识和分析结果。', 'REA returned no verifiable release identity or analysis result.'));
    result.selfme = {route: 'local-cli', version: version.trim().slice(0, 120)};
    if (!destination) { process.stdout.write(JSON.stringify(result)); return; }
    await mkdir(path.dirname(destination), {recursive: true});
    staging = await mkdtemp(path.join(path.dirname(destination), '.selfme-inspection-'));
    const prepared = path.join(staging, 'result.json');
    await writeFile(prepared, JSON.stringify(result, null, 2) + '\n', {mode: 0o600});
    // Publish a complete receipt without replacing a user's previous results.
    await link(prepared, destination);
    console.log(JSON.stringify({tool: 'REA', version: result.selfme.version, artifact: result.subject.name,
      evidence: destination, limitations: result.limitations}, null, 2));
  } finally {
    if (staging) await rm(staging, {recursive:true, force:true});
    await rm(scratch, {recursive:true, force:true});
  }
}
inspect().catch(error => {
  console.error(error.code === 'EEXIST'
    ? message('指定的结果文件已存在。请核对已有结果，或另选文件名。', 'That evidence file already exists. Check it or choose a new filename.')
    : (error.stderr?.trim().slice(-1200) || error.message));
  process.exitCode = error.exit ?? 1;
});
