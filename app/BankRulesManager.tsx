"use client";

import { useState } from "react";
import { saveBankRules } from "./actions";
import {
  type BankRule,
  type RuleCondition,
  type RuleField,
  type TextOp,
  type AmountOp,
  blankRule,
  summarizeRule,
  normalizeImportedRules,
  FIELD_LABELS,
  TEXT_OP_LABELS,
  AMOUNT_OP_LABELS,
} from "@/lib/bank-rules";

function newId(): string {
  try {
    if (typeof crypto !== "undefined" && crypto.randomUUID) return "rule-" + crypto.randomUUID();
  } catch {
    /* ignore */
  }
  return "rule-" + Math.round(Math.abs(Math.sin(performance.now()) * 1e9)).toString(36);
}

const TEXT_OPS: TextOp[] = ["contains", "not_contains", "equals", "startsWith", "regex"];
const AMOUNT_OPS: AmountOp[] = ["gt", "lt", "gte", "lte", "eq", "between"];

export default function BankRulesManager({
  entityId,
  accounts,
  sourceAccounts,
  initialRules,
  onClose,
  onSaved,
}: {
  entityId: string;
  accounts: string[];
  sourceAccounts: string[];
  initialRules: BankRule[];
  onClose: () => void;
  onSaved: (rules: BankRule[]) => void;
}) {
  const [list, setList] = useState<BankRule[]>(initialRules);
  const [editing, setEditing] = useState<BankRule | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const categoryOptions = accounts.includes("Expenses:Uncategorized")
    ? accounts
    : [...accounts, "Expenses:Uncategorized"].sort((a, b) => a.localeCompare(b));

  // Persist the whole list, then notify the parent.
  async function persist(next: BankRule[]) {
    setList(next);
    setSaving(true);
    setError(null);
    const res = await saveBankRules(entityId, next);
    setSaving(false);
    if (!res.ok) {
      setError(res.error || "Could not save rules");
      return;
    }
    onSaved(next);
  }

  function startNew() {
    setEditing(blankRule(newId()));
  }
  function startEdit(rule: BankRule) {
    // Deep clone so cancel discards edits.
    setEditing(JSON.parse(JSON.stringify(rule)));
  }
  function duplicate(rule: BankRule) {
    const copy: BankRule = { ...JSON.parse(JSON.stringify(rule)), id: newId(), name: rule.name + " (copy)" };
    void persist([...list, copy]);
  }
  function remove(id: string) {
    void persist(list.filter((r) => r.id !== id));
  }
  function toggle(id: string) {
    void persist(list.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r)));
  }
  function saveEditing() {
    if (!editing) return;
    if (!editing.name.trim()) {
      setError("Give the rule a name.");
      return;
    }
    const exists = list.some((r) => r.id === editing.id);
    const next = exists ? list.map((r) => (r.id === editing.id ? editing : r)) : [...list, editing];
    setEditing(null);
    void persist(next);
  }

  function exportRules() {
    const data = JSON.stringify(list, null, 2);
    const href = "data:application/json;charset=utf-8;base64," + btoa(unescape(encodeURIComponent(data)));
    const a = document.createElement("a");
    a.href = href;
    a.download = entityId + "-bank-rules.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function importRules(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || "[]"));
        const imported = normalizeImportedRules(parsed, () => newId());
        if (!imported.length) {
          setError("No rules found in that file.");
          return;
        }
        void persist([...list, ...imported]);
      } catch {
        setError("That file isn't valid rules JSON.");
      }
    };
    reader.readAsText(file);
    e.target.value = "";
  }

  // ---- condition editing helpers (operate on the `editing` draft) ----------
  function patch(p: Partial<BankRule>) {
    setEditing((r) => (r ? { ...r, ...p } : r));
  }
  function setCond(i: number, c: Partial<RuleCondition>) {
    setEditing((r) =>
      r ? { ...r, conditions: r.conditions.map((x, j) => (j === i ? { ...x, ...c } : x)) } : r
    );
  }
  function addCond() {
    setEditing((r) =>
      r ? { ...r, conditions: [...r.conditions, { field: "description", op: "contains", value: "" }] } : r
    );
  }
  function removeCond(i: number) {
    setEditing((r) => (r ? { ...r, conditions: r.conditions.filter((_, j) => j !== i) } : r));
  }

  return (
    <div className="modal-overlay" onClick={() => !saving && onClose()}>
      <div className="modal rules-modal" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h2 style={{ margin: 0 }}>Bank rules {saving ? <span className="muted" style={{ fontSize: 12 }}>· saving…</span> : null}</h2>
          <button onClick={onClose}>Close</button>
        </div>
        <p className="muted" style={{ fontSize: 12, marginTop: 6 }}>
          Rules watch each imported bank row and, when all their conditions match, fill in the
          payee, category, and/or memo. Auto-post rules post straight to the ledger. Rules apply
          in list order — the first match wins.
        </p>
        {error ? <div className="notice">{error}</div> : null}

        {editing ? (
          <RuleEditor
            rule={editing}
            categoryOptions={categoryOptions}
            sourceAccounts={sourceAccounts}
            onPatch={patch}
            onSetCond={setCond}
            onAddCond={addCond}
            onRemoveCond={removeCond}
            onSave={saveEditing}
            onCancel={() => {
              setEditing(null);
              setError(null);
            }}
          />
        ) : (
          <>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "10px 0" }}>
              <button className="primary" onClick={startNew}>+ New rule</button>
              <button onClick={exportRules} disabled={!list.length}>Export rules</button>
              <label className="btnlike">
                Import rules
                <input type="file" accept=".json" onChange={importRules} style={{ display: "none" }} />
              </label>
            </div>
            {list.length === 0 ? (
              <p className="muted">No rules yet. Create one to auto-categorize your bank feed.</p>
            ) : (
              <table className="rules-table">
                <thead>
                  <tr>
                    <th style={{ width: 34 }}>On</th>
                    <th>Rule</th>
                    <th style={{ width: 190 }}></th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((r) => (
                    <tr key={r.id} style={{ opacity: r.enabled ? 1 : 0.5 }}>
                      <td>
                        <input type="checkbox" checked={r.enabled} onChange={() => toggle(r.id)} />
                      </td>
                      <td>
                        <strong>{r.name}</strong>
                        {r.autoPost ? <span className="pill" style={{ marginLeft: 6, background: "#dceafe", color: "#1c4b82" }}>auto-post</span> : null}
                        <div className="muted" style={{ fontSize: 11 }}>{summarizeRule(r)}</div>
                      </td>
                      <td className="amount">
                        <button onClick={() => startEdit(r)}>Edit</button>{" "}
                        <button onClick={() => duplicate(r)}>Duplicate</button>{" "}
                        <button className="danger" onClick={() => remove(r.id)}>Delete</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        )}
      </div>

      <style>{`
        .rules-modal { max-width: 860px; width: 92vw; max-height: 88vh; overflow: auto; }
        .rules-table { width: 100%; }
        .rules-table td, .rules-table th { vertical-align: top; padding: 6px 4px; border-bottom: 1px solid var(--line); }
        .btnlike { display:inline-flex; align-items:center; padding:6px 12px; border:1px solid var(--line); border-radius:6px; cursor:pointer; font-weight:600; font-size:13px; }
        .rule-editor { border:1px solid var(--line); border-radius:8px; padding:12px; margin-top:8px; }
        .rule-row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-bottom:8px; }
        .rule-cond { display:flex; gap:6px; align-items:center; flex-wrap:wrap; margin-bottom:6px; }
        .rule-editor label { display:flex; flex-direction:column; gap:3px; font-size:11px; font-weight:600; }
        .rule-editor .grow { flex:1; min-width:140px; }
      `}</style>
    </div>
  );
}

function RuleEditor({
  rule,
  categoryOptions,
  sourceAccounts,
  onPatch,
  onSetCond,
  onAddCond,
  onRemoveCond,
  onSave,
  onCancel,
}: {
  rule: BankRule;
  categoryOptions: string[];
  sourceAccounts: string[];
  onPatch: (p: Partial<BankRule>) => void;
  onSetCond: (i: number, c: Partial<RuleCondition>) => void;
  onAddCond: () => void;
  onRemoveCond: (i: number) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="rule-editor">
      <div className="rule-row">
        <label className="grow">
          Rule name
          <input value={rule.name} onChange={(e) => onPatch({ name: e.target.value })} placeholder="e.g. Amex autopay" />
        </label>
        <label>
          Applies to
          <select value={rule.direction} onChange={(e) => onPatch({ direction: e.target.value as BankRule["direction"] })}>
            <option value="any">Money in or out</option>
            <option value="in">Money in only</option>
            <option value="out">Money out only</option>
          </select>
        </label>
        <label>
          Account
          <select value={rule.account} onChange={(e) => onPatch({ account: e.target.value })}>
            <option value="">All accounts</option>
            {sourceAccounts.map((a) => (
              <option key={a} value={a}>{a}</option>
            ))}
          </select>
        </label>
      </div>

      <div className="muted" style={{ fontSize: 11, fontWeight: 600, margin: "8px 0 4px" }}>
        WHEN all of these match:
      </div>
      {rule.conditions.map((c, i) => {
        const isAmount = c.field === "amount";
        const ops = isAmount ? AMOUNT_OPS : TEXT_OPS;
        const opLabels = isAmount ? AMOUNT_OP_LABELS : TEXT_OP_LABELS;
        return (
          <div className="rule-cond" key={i}>
            <select
              value={c.field}
              onChange={(e) => {
                const field = e.target.value as RuleField;
                // Reset op to a valid one for the new field type.
                const op = field === "amount" ? "gt" : "contains";
                onSetCond(i, { field, op });
              }}
            >
              {(Object.keys(FIELD_LABELS) as RuleField[]).map((f) => (
                <option key={f} value={f}>{FIELD_LABELS[f]}</option>
              ))}
            </select>
            <select value={c.op} onChange={(e) => onSetCond(i, { op: e.target.value as RuleCondition["op"] })}>
              {ops.map((op) => (
                <option key={op} value={op}>{(opLabels as Record<string, string>)[op]}</option>
              ))}
            </select>
            <input
              value={c.value}
              onChange={(e) => onSetCond(i, { value: e.target.value })}
              placeholder={isAmount ? "amount" : "text"}
              style={{ width: isAmount ? 90 : 200 }}
            />
            {isAmount && c.op === "between" ? (
              <>
                <span className="muted">and</span>
                <input
                  value={c.value2 || ""}
                  onChange={(e) => onSetCond(i, { value2: e.target.value })}
                  placeholder="upper"
                  style={{ width: 90 }}
                />
              </>
            ) : null}
            <button className="danger" onClick={() => onRemoveCond(i)} title="Remove condition" style={{ padding: "2px 8px", minHeight: 0 }}>
              ×
            </button>
          </div>
        );
      })}
      <button onClick={onAddCond} style={{ padding: "2px 8px", minHeight: 0, fontSize: 12 }}>+ Condition</button>

      <div className="muted" style={{ fontSize: 11, fontWeight: 600, margin: "12px 0 4px" }}>
        THEN do this:
      </div>
      <div className="rule-row">
        <label>
          Set category
          <select value={rule.setCategory} onChange={(e) => onPatch({ setCategory: e.target.value })}>
            <option value="">(leave unchanged)</option>
            {categoryOptions.map((a) => (
              <option key={a} value={a}>{a}</option>
            ))}
          </select>
        </label>
        <label className="grow">
          Set payee
          <input value={rule.setPayee} onChange={(e) => onPatch({ setPayee: e.target.value })} placeholder="(leave unchanged)" />
        </label>
      </div>
      <div className="rule-row">
        <label className="grow">
          Set memo
          <input value={rule.setMemo} onChange={(e) => onPatch({ setMemo: e.target.value })} placeholder="(leave unchanged)" />
        </label>
        <label className="radio" style={{ flexDirection: "row", alignItems: "center", alignSelf: "flex-end", gap: 6 }}>
          <input type="checkbox" checked={rule.autoPost} onChange={(e) => onPatch({ autoPost: e.target.checked })} />
          Auto-post (no approval)
        </label>
      </div>

      <div style={{ display: "flex", gap: 8, marginTop: 10, justifyContent: "flex-end" }}>
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" onClick={onSave}>Save rule</button>
      </div>
    </div>
  );
}
