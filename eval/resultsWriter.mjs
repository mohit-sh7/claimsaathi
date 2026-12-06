import { promises as fs } from "node:fs";
import path from "node:path";

const STATE_PATH = path.resolve(process.cwd(), "eval", ".results-state.json");
const RESULTS_MD_PATH = path.resolve(process.cwd(), "eval", "RESULTS.md");

export async function updateEvalResults(sectionKey, sectionData) {
  let state = { signature: null, nonpayable: null };
  try {
    const raw = await fs.readFile(STATE_PATH, "utf8");
    const parsed = JSON.parse(raw);
    state = { ...state, ...parsed };
  } catch {
    // First run
  }

  state[sectionKey] = {
    ...sectionData,
    updatedAt: new Date().toISOString(),
  };

  await fs.writeFile(STATE_PATH, JSON.stringify(state, null, 2) + "\n", "utf8");

  const nowIso = new Date().toISOString();
  const sig = state.signature;
  const np = state.nonpayable;

  const lines = [
    "# ClaimSaathi Evaluation Results",
    "",
    `- **Last Updated:** ${nowIso}`,
    `- **Synthetic Signature Dataset Size:** ${sig?.synthetic?.pageCount ?? "Not run"} page(s) across ${sig?.synthetic?.docCount ?? "Not run"} doc(s) (**SYNTHETIC DATA — CI SMOKE TEST ONLY**)`,
    `- **Real Signature Dataset Size:** ${sig?.real ? `${sig.real.pageCount} page(s) across ${sig.real.docCount} doc(s)` : "0 (not supplied yet — see eval/README.md)"}`,
    `- **Synthetic Non-Payable Dataset Size:** ${np?.synthetic?.lineCount ?? "Not run"} bill line(s) (**SYNTHETIC DATA — CI SMOKE TEST ONLY**)`,
    `- **Real Non-Payable Dataset Size:** ${np?.real ? `${np.real.lineCount} bill line(s)` : "0 (not supplied yet — see eval/README.md)"}`,
    "",
    "---",
    "",
    "## 1. Signature Detection (`npm run eval:signature`)",
    "",
  ];

  if (!sig) {
    lines.push("_Not run yet. Execute `npm run eval:signature`._", "");
  } else {
    lines.push("### Synthetic Smoke Dataset (**SYNTHETIC DATA — CI SMOKE TEST ONLY**)", "");
    if (sig.synthetic) {
      const s = sig.synthetic;
      lines.push(
        `Run date: \`${sig.updatedAt}\` | Pages evaluated: **${s.pageCount}** | Box-labelled positive pages: **${s.boxedPageCount}**`,
        "",
        "| Split | Metric Scope | TP | FP | FN | TN | Precision | Recall | F1 |",
        "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
        `| SYNTHETIC | Page presence (\`hasSignature\`) | ${s.pageMetrics.tp} | ${s.pageMetrics.fp} | ${s.pageMetrics.fn} | ${s.pageMetrics.tn} | ${s.pageMetrics.precision} | ${s.pageMetrics.recall} | ${s.pageMetrics.f1} |`,
        `| SYNTHETIC | Box detection (\`IoU >= 0.5\`) | ${s.boxMetrics ? s.boxMetrics.tp : "N/A"} | ${s.boxMetrics ? s.boxMetrics.fp : "N/A"} | ${s.boxMetrics ? s.boxMetrics.fn : "N/A"} | - | ${s.boxMetrics ? s.boxMetrics.precision : "N/A"} | ${s.boxMetrics ? s.boxMetrics.recall : "N/A"} | ${s.boxMetrics ? s.boxMetrics.f1 : "N/A"} |`,
        ""
      );
      if (s.detectorNote) {
        lines.push(`> Note: ${s.detectorNote}`, "");
      }
    }

    lines.push("### Real Redacted Dataset (`eval/real/`)", "");
    if (!sig.real) {
      lines.push(
        "No real dataset present at `eval/real/manifest.json`. Supply 50–100 redacted, permission-cleared documents per `eval/README.md` before quoting real-world signature metrics.",
        ""
      );
    } else {
      const r = sig.real;
      lines.push(
        `Run date: \`${sig.updatedAt}\` | Pages evaluated: **${r.pageCount}** | Box-labelled pages: **${r.boxedPageCount}**`,
        "",
        "| Split | Metric Scope | TP | FP | FN | TN | Precision | Recall | F1 |",
        "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
        `| REAL | Page presence (\`hasSignature\`) | ${r.pageMetrics.tp} | ${r.pageMetrics.fp} | ${r.pageMetrics.fn} | ${r.pageMetrics.tn} | ${r.pageMetrics.precision} | ${r.pageMetrics.recall} | ${r.pageMetrics.f1} |`,
        `| REAL | Box detection (\`IoU >= 0.5\`) | ${r.boxMetrics ? r.boxMetrics.tp : "N/A"} | ${r.boxMetrics ? r.boxMetrics.fp : "N/A"} | ${r.boxMetrics ? r.boxMetrics.fn : "N/A"} | - | ${r.boxMetrics ? r.boxMetrics.precision : "N/A"} | ${r.boxMetrics ? r.boxMetrics.recall : "N/A"} | ${r.boxMetrics ? r.boxMetrics.f1 : "N/A"} |`,
        ""
      );
    }
  }

  lines.push("## 2. Non-Payable Classification (`npm run eval:nonpayable`)", "");
  if (!np) {
    lines.push("_Not run yet. Execute `npm run eval:nonpayable`._", "");
  } else {
    const renderNpBlock = (title, splitLabel, data) => {
      lines.push(`### ${title}`, "");
      if (!data) {
        lines.push(
          "No real dataset present at `eval/real/manifest.json`. Supply 50–100 redacted, permission-cleared documents per `eval/README.md` before quoting real-world non-payable accuracy.",
          ""
        );
        return;
      }
      lines.push(
        `Run date: \`${np.updatedAt}\` | Bill lines evaluated: **${data.lineCount}**`,
        "",
        "| Split | Pipeline Mode | TP | FP | FN | TN | Precision | Recall | F1 |",
        "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
        `| ${splitLabel} | Deterministic Rules Only (\`matchNonPayableRule\`) | ${data.rulesOnly.tp} | ${data.rulesOnly.fp} | ${data.rulesOnly.fn} | ${data.rulesOnly.tn} | ${data.rulesOnly.precision} | ${data.rulesOnly.recall} | ${data.rulesOnly.f1} |`
      );
      if (data.rulesPlusLlm) {
        lines.push(
          `| ${splitLabel} | Rules + LLM Fallback | ${data.rulesPlusLlm.tp} | ${data.rulesPlusLlm.fp} | ${data.rulesPlusLlm.fn} | ${data.rulesPlusLlm.tn} | ${data.rulesPlusLlm.precision} | ${data.rulesPlusLlm.recall} | ${data.rulesPlusLlm.f1} |`
        );
      } else {
        lines.push(
          `| ${splitLabel} | Rules + LLM Fallback | - | - | - | - | Skipped (\`GEMINI_API_KEY\` unset) | - | - |`
        );
      }
      lines.push("");

      lines.push(
        `**False Positives (Rules Only):** ${data.rulesOnly.falsePositives.length > 0 ? data.rulesOnly.falsePositives.map((x) => `\`${x}\``).join(", ") : "None"}`,
        "",
        `**False Negatives (Rules Only):** ${data.rulesOnly.falseNegatives.length > 0 ? data.rulesOnly.falseNegatives.map((x) => `\`${x}\``).join(", ") : "None"}`,
        ""
      );
      if (data.rulesPlusLlm) {
        lines.push(
          `**False Positives (Rules + LLM):** ${data.rulesPlusLlm.falsePositives.length > 0 ? data.rulesPlusLlm.falsePositives.map((x) => `\`${x}\``).join(", ") : "None"}`,
          "",
          `**False Negatives (Rules + LLM):** ${data.rulesPlusLlm.falseNegatives.length > 0 ? data.rulesPlusLlm.falseNegatives.map((x) => `\`${x}\``).join(", ") : "None"}`,
          ""
        );
      }
    };

    renderNpBlock(
      "Synthetic Smoke Dataset (**SYNTHETIC DATA — CI SMOKE TEST ONLY**)",
      "SYNTHETIC",
      np.synthetic
    );
    renderNpBlock("Real Redacted Dataset (`eval/real/`)", "REAL", np.real);
  }

  await fs.writeFile(RESULTS_MD_PATH, lines.join("\n"), "utf8");
}
