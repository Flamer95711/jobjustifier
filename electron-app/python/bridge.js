// Spawns the existing Python model to score scraped records. Keeps the
// trained sklearn pipeline as the single source of truth for fraud scoring
// instead of re-implementing feature engineering in JS.

const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");
const os = require("os");

const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const SCORE_SCRIPT = path.join(PROJECT_ROOT, "src", "score_records.py");

function pickPython() {
  const explicit = process.env.PYTHON_BIN || process.env.PYTHON;
  if (explicit && fs.existsSync(explicit)) return explicit;

  const candidates = [
    explicit,
    path.join(PROJECT_ROOT, ".venv", "bin", "python"),
    path.join(PROJECT_ROOT, "venv", "bin", "python"),
    path.join(os.homedir(), "anaconda3", "bin", "python"),
    path.join(os.homedir(), "miniconda3", "bin", "python"),
    process.env.CONDA_PREFIX ? path.join(process.env.CONDA_PREFIX, "bin", "python") : null,
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return process.platform === "win32" ? "python" : "python3";
}

function scoreRecords(records, { threshold = 0.5 } = {}) {
  return new Promise((resolve, reject) => {
    if (!records || records.length === 0) {
      resolve([]);
      return;
    }
    const proc = spawn(pickPython(), [SCORE_SCRIPT, "--threshold", String(threshold)], {
      cwd: PROJECT_ROOT,
      env: { ...process.env, PYTHONIOENCODING: "utf-8" },
    });

    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (chunk) => (stdout += chunk));
    proc.stderr.on("data", (chunk) => (stderr += chunk));

    proc.on("error", (err) => reject(new Error(`Failed to launch ${pickPython()}: ${err.message}`)));

    proc.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(stderr.trim() || `score_records.py exited with code ${code}`));
        return;
      }
      try {
        const parsed = JSON.parse(stdout);
        if (parsed && parsed.error) {
          reject(new Error(parsed.error));
          return;
        }
        resolve(parsed);
      } catch (err) {
        reject(new Error(`Could not parse scoring output: ${err.message}\n${stdout}`));
      }
    });

    proc.stdin.write(JSON.stringify(records));
    proc.stdin.end();
  });
}

module.exports = { scoreRecords };
