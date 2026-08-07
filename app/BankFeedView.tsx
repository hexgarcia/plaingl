"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import {
  getAccounts,
  commitBankFeed,
  getFeedSignatures,
  recordDeletedFeedRows,
  getBankRules,
} from "./actions";
import { parseBankRows, toCents, fromCents } from "@/lib/beancount";
import { feedSignature } from "@/lib/feed-signature";
import { type BankRule, firstMatchingRule } from "@/lib/bank-rules";
import BankRulesManager from "./BankRulesManager";

const UNCATEGORIZED = "Expenses:Uncategorized";

function money(cents: number): string {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100).toLocaleString();
  const body = "$" + dollars + "." + String(abs % 100).padStart(2, "0");
  return neg ? "-" + body : body;
}

function root(account: string): string {
  return (account || "").split(":")[0];
}

type Filter = "all" | "in" | "out";
type SortKey = "original" | "date" | "description" | "amount";

interface Split {
  key: number;
  category: string;
  amount: string; // signed decimal string; only meaningful when a row has 2+ splits
}

interface Row {
  key: number;
  originalIndex: number;
  date: string;
  payee: string;
  description: string;
  ref: string;
  amountCents: number; // effective (flip already applied)
  splits: Split[]; // length 1 = simple (single category); 2+ = split
  selected: boolean;
  bankMemo: string; // original downloaded line, verbatim
  posted: boolean; // matches a transaction already in the ledger
  postedTxId: string; // id of the matched ledger transaction (for deep-linking)
  postedAccount: string; // account the match was found on
  deleted: boolean; // matches a row removed from the queue in the past
  // Immutable snapshot of the parsed row, so rules always match the original
  // downloaded data even after a rule has rewritten the payee/memo.
  orig: { description: string; payee: string; ref: string; bankMemo: string };
  ruleName: string; // name of the rule that last matched this row ("" = none)
  ruleAutoPost: boolean; // the matching rule marks this row for auto-posting
}

let SEQ = 1;

export default function BankFeedView({
  entityId,
  onChange,
}: {
  entityId: string;
  onChange?: () => void;
}) {
  const [accounts, setAccounts] = useState<string[]>([]);
  const [source, setSource] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [flip, setFlip] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [statusFilter, setStatusFilter] = useState<"all" | "posted" | "pending">("all");
  const [sortKey, setSortKey] = useState<SortKey>("original");
  const [bulk, setBulk] = useState(UNCATEGORIZED);
  const [descFilter, setDescFilter] = useState("");
  const [paste, setPaste] = useState("");
  const [fileName, setFileName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);
  const shiftRef = useRef(false);
  const [lastKey, setLastKey] = useState<number | null>(null);
  const [rules, setRules] = useState<BankRule[]>([]);
  const [showRules, setShowRules] = useState(false);

  useEffect(() => {
    startTransition(async () => {
      const accs = await getAccounts(entityId);
      setAccounts(accs);
      setSource(accs.find((a) => a.startsWith("Assets")) || accs[0] || "");
    });
    getBankRules(entityId).then(setRules);
  }, [entityId]);

  // Re-flag and re-apply rules when the source account changes (both are
  // source-specific: posted matches and account-scoped rules).
  useEffect(() => {
    if (rows.length) {
      void flagRows();
      applyRules();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  const sourceAccounts = useMemo(
    () => accounts.filter((a) => root(a) === "Assets" || root(a) === "Liabilities"),
    [accounts]
  );
  const categoryAccounts = useMemo(() => {
    const set = new Set(accounts);
    set.add(UNCATEGORIZED);
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [accounts]);

  function loadRows(text: string) {
    setError(null);
    setOkMsg(null);
    const parsed = parseBankRows(text);
    if (!parsed.length) {
      setError("No transactions found. Expected columns: Date, Description, Amount, Ref (Payee optional).");
      setRows([]);
      return;
    }
    const s = flip ? -1 : 1;
    setRows(
      parsed.map((r, i) => ({
        key: SEQ++,
        originalIndex: i,
        date: r.date,
        payee: r.payee,
        description: r.description,
        ref: r.ref,
        amountCents: r.amountCents * s,
        splits: [{ key: SEQ++, category: UNCATEGORIZED, amount: "" }],
        selected: false,
        bankMemo: r.raw,
        posted: false,
        postedTxId: "",
        postedAccount: "",
        deleted: false,
        orig: { description: r.description, payee: r.payee, ref: r.ref, bankMemo: r.raw },
        ruleName: "",
        ruleAutoPost: false,
      }))
    );
    setLastKey(null);
    void flagRows();
    // Auto-apply rules on load so categories/payees/memos are pre-filled.
    applyRules();
  }

  // Run the rules over every row (matching against each row's ORIGINAL parsed
  // data), filling in payee/category/memo and tagging which rule matched. Simple
  // (single-category) rows get the rule's category; existing splits are left as
  // they are. Called on load and via the "Apply rules" button.
  function applyRules(useRules: BankRule[] = rules, src: string = source) {
    if (!useRules.length) return;
    setRows((prev) =>
      prev.map((r) => {
        const match = firstMatchingRule(
          useRules,
          {
            description: r.orig.description,
            payee: r.orig.payee,
            amountCents: r.amountCents,
            ref: r.orig.ref,
            bankMemo: r.orig.bankMemo,
          },
          src
        );
        if (!match) return { ...r, ruleName: "", ruleAutoPost: false };
        const next = { ...r };
        if (match.setPayee) next.payee = match.setPayee;
        if (match.setMemo) next.description = match.setMemo;
        if (match.setCategory && next.splits.length === 1) {
          next.splits = [{ ...next.splits[0], category: match.setCategory }];
        }
        next.ruleName = match.name;
        next.ruleAutoPost = match.autoPost;
        return next;
      })
    );
  }

  // Flag rows that match a transaction already posted to the ledger (against the
  // current source account, carrying its id for deep-linking) or a row deleted
  // from the queue in the past.
  async function flagRows() {
    const sig = await getFeedSignatures(entityId, source);
    const postedMap = new Map(sig.posted.map((p) => [p.sig, p]));
    const deleted = new Set(sig.deleted);
    setRows((prev) =>
      prev.map((r) => {
        const key = feedSignature(r.date, r.amountCents, r.description);
        const pm = postedMap.get(key);
        return {
          ...r,
          posted: !!pm,
          postedTxId: pm?.id || "",
          postedAccount: pm?.account || "",
          deleted: deleted.has(key),
        };
      })
    );
  }

  function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => loadRows(String(reader.result || ""));
    reader.readAsText(file);
  }

  function toggleFlip(v: boolean) {
    setFlip(v);
    // Negate every amount in place so the effective figures stay consistent —
    // including any split amounts the user already typed.
    setRows((prev) =>
      prev.map((r) => ({
        ...r,
        amountCents: -r.amountCents,
        splits: r.splits.map((sp) => ({
          ...sp,
          amount: sp.amount ? fromCents(-toCents(sp.amount)) : sp.amount,
        })),
      }))
    );
    // Amounts changed, so re-evaluate the posted/deleted flags.
    void flagRows();
  }

  // Remove a row from the queue and remember it so future imports flag it as
  // previously deleted (persisted in the ledger file).
  function deleteRow(row: Row) {
    setRows((prev) => prev.filter((r) => r.key !== row.key));
    setOkMsg(null);
    startTransition(async () => {
      await recordDeletedFeedRows(entityId, [
        { date: row.date, amountCents: row.amountCents, description: row.description },
      ]);
    });
  }

  // Remove every checked row from the queue at once, remembering each so future
  // imports flag it. Handy for clearing out already-posted rows in bulk.
  function deleteSelected() {
    const toRemove = rows.filter((r) => r.selected);
    if (!toRemove.length) return;
    const keys = new Set(toRemove.map((r) => r.key));
    setRows((prev) => prev.filter((r) => !keys.has(r.key)));
    setOkMsg(null);
    startTransition(async () => {
      await recordDeletedFeedRows(
        entityId,
        toRemove.map((r) => ({ date: r.date, amountCents: r.amountCents, description: r.description }))
      );
    });
  }

  // ---- per-row field editing ----------------------------------------------
  function patchRow(key: number, patch: Partial<Row>) {
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
    setOkMsg(null);
  }
  function setSplit(rowKey: number, splitKey: number, patch: Partial<Split>) {
    setRows((prev) =>
      prev.map((r) =>
        r.key === rowKey
          ? { ...r, splits: r.splits.map((s) => (s.key === splitKey ? { ...s, ...patch } : s)) }
          : r
      )
    );
    setOkMsg(null);
  }
  function addSplit(rowKey: number) {
    setRows((prev) =>
      prev.map((r) => {
        if (r.key !== rowKey) return r;
        // First split: seed with the full amount so the user reallocates from it.
        const splits =
          r.splits.length === 1
            ? [{ ...r.splits[0], amount: fromCents(r.amountCents) }]
            : r.splits.slice();
        splits.push({ key: SEQ++, category: UNCATEGORIZED, amount: "" });
        return { ...r, splits };
      })
    );
    setOkMsg(null);
  }
  function removeSplit(rowKey: number, splitKey: number) {
    setRows((prev) =>
      prev.map((r) => {
        if (r.key !== rowKey) return r;
        let splits = r.splits.filter((s) => s.key !== splitKey);
        if (splits.length <= 1) splits = [{ ...splits[0], amount: "" }]; // collapse to simple
        return { ...r, splits };
      })
    );
    setOkMsg(null);
  }

  // ---- filter + sort ------------------------------------------------------
  const visibleRows = useMemo(() => {
    const q = descFilter.trim().toLowerCase();
    const match = (r: Row) => {
      const dir = filter === "all" ? true : filter === "in" ? r.amountCents > 0 : r.amountCents < 0;
      if (!dir) return false;
      const status =
        statusFilter === "all" ? true : statusFilter === "posted" ? r.posted : !r.posted;
      if (!status) return false;
      if (!q) return true;
      return (
        r.description.toLowerCase().includes(q) ||
        r.payee.toLowerCase().includes(q) ||
        r.bankMemo.toLowerCase().includes(q)
      );
    };
    const out = rows.filter(match);
    const byIndex = (a: Row, b: Row) => a.originalIndex - b.originalIndex;
    if (sortKey === "date") out.sort((a, b) => a.date.localeCompare(b.date) || byIndex(a, b));
    else if (sortKey === "description")
      out.sort((a, b) => a.description.localeCompare(b.description) || byIndex(a, b));
    else if (sortKey === "amount") out.sort((a, b) => a.amountCents - b.amountCents || byIndex(a, b));
    else out.sort(byIndex);
    return out;
  }, [rows, filter, sortKey, descFilter, statusFilter]);

  // ---- split math + validity ---------------------------------------------
  function splitSum(r: Row): number {
    return r.splits.reduce((s, sp) => s + toCents(sp.amount), 0);
  }
  function remaining(r: Row): number {
    return r.amountCents - splitSum(r);
  }
  function rowValid(r: Row): boolean {
    if (r.splits.length === 1) return !!r.splits[0].category && r.amountCents !== 0;
    return (
      r.splits.every((s) => s.category && toCents(s.amount) !== 0) && splitSum(r) === r.amountCents
    );
  }

  // ---- selection ----------------------------------------------------------
  function handleCheck(row: Row) {
    const shift = shiftRef.current;
    shiftRef.current = false;
    const vis = visibleRows;
    const newState = !row.selected;
    if (shift && lastKey != null) {
      const anchor = vis.findIndex((r) => r.key === lastKey);
      const cur = vis.findIndex((r) => r.key === row.key);
      if (anchor !== -1 && cur !== -1) {
        const [lo, hi] = [Math.min(anchor, cur), Math.max(anchor, cur)];
        const keys = new Set(vis.slice(lo, hi + 1).map((r) => r.key));
        setRows((prev) => prev.map((r) => (keys.has(r.key) ? { ...r, selected: newState } : r)));
        setLastKey(row.key);
        return;
      }
    }
    setRows((prev) => prev.map((r) => (r.key === row.key ? { ...r, selected: newState } : r)));
    setLastKey(row.key);
  }
  function selectVisible(state: boolean) {
    const keys = new Set(visibleRows.map((r) => r.key));
    setRows((prev) => prev.map((r) => (keys.has(r.key) ? { ...r, selected: state } : r)));
  }

  const selectedRows = rows.filter((r) => r.selected);
  const selectedInvalid = selectedRows.filter((r) => !rowValid(r)).length;
  const moneyIn = visibleRows.filter((r) => r.amountCents > 0).reduce((s, r) => s + r.amountCents, 0);
  const moneyOut = visibleRows.filter((r) => r.amountCents < 0).reduce((s, r) => s + r.amountCents, 0);

  function clearAll() {
    setRows([]);
    setPaste("");
    setFileName("");
    setError(null);
    setOkMsg(null);
    setLastKey(null);
    if (fileRef.current) fileRef.current.value = "";
  }

  // Batch-categorize ONLY the currently checked rows (not the whole queue).
  function applyBulk() {
    setRows((prev) =>
      prev.map((r) =>
        r.selected && r.splits.length === 1
          ? { ...r, splits: [{ ...r.splits[0], category: bulk }] }
          : r
      )
    );
    setOkMsg(null);
  }

  // Post a specific set of rows to the ledger (shared by manual posting and
  // one-shot auto-posting). `suffix` is appended to the success message.
  function postRows(rowsToPost: Row[], suffix: string) {
    setError(null);
    setOkMsg(null);
    if (!source) {
      setError("Choose the source bank or credit-card account first.");
      return;
    }
    if (!rowsToPost.length) {
      setError("No transactions to post.");
      return;
    }
    if (rowsToPost.some((r) => !rowValid(r))) {
      setError("Some rows aren't fully categorized or their splits don't add up. Fix them or deselect.");
      return;
    }
    const payload = rowsToPost.map((r) => ({
      date: r.date,
      payee: r.payee,
      description: r.description,
      ref: r.ref,
      amountCents: r.amountCents,
      bankMemo: r.bankMemo,
      splits:
        r.splits.length === 1
          ? [{ category: r.splits[0].category, amountCents: r.amountCents }]
          : r.splits.map((s) => ({ category: s.category, amountCents: toCents(s.amount) })),
    }));
    const postedKeys = new Set(rowsToPost.map((r) => r.key));
    startTransition(async () => {
      const res = await commitBankFeed(entityId, source, payload);
      if (!res.ok) {
        setError(res.error || "Could not add transactions.");
        return;
      }
      setAccounts(await getAccounts(entityId)); // pick up any auto-created categories
      const left = rows.filter((r) => !postedKeys.has(r.key));
      setRows(left);
      setLastKey(null);
      setOkMsg(`Added ${res.added} transaction(s)${suffix}. ${left.length} left in the feed.`);
      onChange?.();
      void flagRows(); // newly posted rows now flag any duplicates left in the feed
    });
  }

  function commit() {
    postRows(selectedRows, "");
  }

  // Rows an enabled auto-post rule matched (and that aren't already posted) —
  // posted in one click without per-row approval.
  const autoPostRows = rows.filter((r) => r.ruleAutoPost && !r.posted);
  function postAutoRules() {
    postRows(autoPostRows, " via auto-post rules");
  }

  const allVisibleSelected = visibleRows.length > 0 && visibleRows.every((r) => r.selected);

  // The green "post selected" action is shown both above and below the table so
  // it's reachable whether the user scrolls to the top or the bottom of a long
  // feed. Rendered from helpers to keep the two copies identical.
  function postButton() {
    return (
      <button className="primary" onClick={commit} disabled={pending || selectedRows.length === 0}>
        {pending ? "Adding…" : `Add ${selectedRows.length || ""} selected to ledger`}
      </button>
    );
  }
  function invalidNote() {
    return selectedInvalid ? (
      <span className="muted" style={{ color: "#b3261e", fontSize: 12 }}>
        {selectedInvalid} selected row(s) need attention (category or split total).
      </span>
    ) : null;
  }

  return (
    <div className="grid">
      <div className="panel span-12">
        <h2 style={{ marginTop: 0 }}>Bank feed</h2>
        <p className="muted" style={{ marginTop: 0 }}>
          Upload a CSV of bank or credit-card transactions (Date, Description, Amount, optional
          Payee and Ref). Pick the one account they belong to, categorize each row (split a row
          into several categories if needed), select the ones to post, and add them to the ledger.
          Negative amounts are money leaving the account; positive amounts are money coming in.
        </p>

        {error ? <div className="notice">{error}</div> : null}
        {okMsg ? (
          <div className="notice" style={{ borderColor: "var(--accent)", background: "#e7f1ec", color: "#1c4d3e" }}>
            {okMsg}
          </div>
        ) : null}

        <div className="form-grid" style={{ alignItems: "end" }}>
          <label className="wide">
            Source account (bank / credit card)
            <select value={source} onChange={(e) => setSource(e.target.value)}>
              {sourceAccounts.length === 0 ? <option value="">No bank accounts yet</option> : null}
              {sourceAccounts.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </label>
          <label className="wide">
            CSV file
            <input ref={fileRef} type="file" accept=".csv,.txt" onChange={onFile} className="file-input" />
            {fileName ? <span className="muted" style={{ fontSize: 11, fontWeight: 400 }}>Loaded {fileName}</span> : null}
          </label>
          <label className="radio" style={{ alignSelf: "center" }}>
            <input type="checkbox" checked={flip} onChange={(e) => toggleFlip(e.target.checked)} />
            Flip signs
          </label>
        </div>

        <details style={{ marginTop: 12 }}>
          <summary className="muted" style={{ cursor: "pointer", fontSize: 13 }}>
            …or paste rows instead of uploading a file
          </summary>
          <textarea
            style={{
              width: "100%",
              minHeight: 110,
              marginTop: 8,
              border: "1px solid var(--line)",
              borderRadius: 6,
              padding: 10,
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
              fontSize: 13,
              lineHeight: 1.5,
            }}
            placeholder={"Date,Description,Amount,Ref\n6/4/26,SHELL OIL,-64.32,\n6/5/26,CLIENT DEPOSIT,375.00,1042"}
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
          />
          <button style={{ marginTop: 8 }} onClick={() => loadRows(paste)} disabled={!paste.trim()}>
            Load pasted rows
          </button>
        </details>
      </div>

      <div className="panel span-12">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <h2 style={{ margin: 0 }}>Review &amp; categorize</h2>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            {rows.length ? (
              <span className="pill">
                {selectedRows.length} of {rows.length} selected
              </span>
            ) : null}
            {rows.length && rules.length ? (
              <button onClick={() => applyRules()} title="Re-run all rules over the current rows">
                Apply rules
              </button>
            ) : null}
            {autoPostRows.length ? (
              <button
                className="primary"
                onClick={postAutoRules}
                disabled={pending}
                title="Post every row matched by an auto-post rule, in one shot"
              >
                Auto-post {autoPostRows.length}
              </button>
            ) : null}
            <button onClick={() => setShowRules(true)} title="Create and manage bank rules">
              ⚙ Rules{rules.length ? ` (${rules.length})` : ""}
            </button>
          </div>
        </div>

        {rows.length ? (
          <div className="bf-controls">
            <div className="bf-control">
              <span className="bf-lbl">Filter</span>
              <input
                value={descFilter}
                onChange={(e) => setDescFilter(e.target.value)}
                placeholder="e.g. American Express"
                style={{ width: 200 }}
              />
              {descFilter ? (
                <button onClick={() => setDescFilter("")} title="Clear filter">
                  ×
                </button>
              ) : null}
            </div>
            <div className="bf-control">
              <span className="bf-lbl">Show</span>
              <select value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
                <option value="all">All</option>
                <option value="in">Money in</option>
                <option value="out">Money out</option>
              </select>
            </div>
            <div className="bf-control">
              <span className="bf-lbl">Status</span>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as "all" | "posted" | "pending")}
              >
                <option value="all">All</option>
                <option value="pending">Pending (not posted)</option>
                <option value="posted">Already posted</option>
              </select>
            </div>
            <div className="bf-control">
              <span className="bf-lbl">Sort by</span>
              <select value={sortKey} onChange={(e) => setSortKey(e.target.value as SortKey)}>
                <option value="original">Original order</option>
                <option value="date">Date</option>
                <option value="description">Description</option>
                <option value="amount">Amount</option>
              </select>
            </div>
            <div className="bf-control">
              <button onClick={() => selectVisible(true)}>Select shown</button>
              <button onClick={() => selectVisible(false)}>Select none</button>
              <button
                className="danger"
                onClick={deleteSelected}
                disabled={selectedRows.length === 0}
                title="Remove the checked rows from the queue (remembered for future imports)"
              >
                Delete {selectedRows.length || ""} checked
              </button>
            </div>
            <div className="bf-control">
              <span className="bf-lbl">Set checked to</span>
              <select value={bulk} onChange={(e) => setBulk(e.target.value)}>
                {categoryAccounts.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
              <button onClick={applyBulk} disabled={selectedRows.length === 0} title="Applies to checked rows only">
                Apply to {selectedRows.length || ""} checked
              </button>
            </div>
          </div>
        ) : null}

        {rows.length ? (
          <div
            style={{
              display: "flex",
              gap: 8,
              marginTop: 12,
              alignItems: "center",
              flexWrap: "wrap",
              justifyContent: "flex-end",
            }}
          >
            {invalidNote()}
            {postButton()}
          </div>
        ) : null}

        <table className="bf-table" style={{ marginTop: 12 }}>
          <thead>
            <tr>
              <th style={{ width: 30 }}>
                <input
                  type="checkbox"
                  checked={allVisibleSelected}
                  onChange={(e) => selectVisible(e.target.checked)}
                  title="Select all shown"
                  disabled={visibleRows.length === 0}
                />
              </th>
              <th style={{ width: 92, cursor: "pointer" }} onClick={() => setSortKey("date")} title="Sort by date">
                Date{sortKey === "date" ? " ↓" : ""}
              </th>
              <th>Payee</th>
              <th style={{ cursor: "pointer" }} onClick={() => setSortKey("description")} title="Sort by description">
                Description{sortKey === "description" ? " ↓" : ""}
              </th>
              <th style={{ width: 84 }}>Ref</th>
              <th
                className="amount"
                style={{ width: 110, cursor: "pointer" }}
                onClick={() => setSortKey("amount")}
                title="Sort by amount"
              >
                Amount{sortKey === "amount" ? " ↓" : ""}
              </th>
              <th style={{ width: 280 }}>Category</th>
              <th style={{ width: 40 }}></th>
            </tr>
          </thead>
          <tbody>
            {visibleRows.length === 0 ? (
              <tr>
                <td className="muted" colSpan={8}>
                  {rows.length ? "No rows match this filter." : "Upload or paste a CSV to see transactions here."}
                </td>
              </tr>
            ) : (
              visibleRows.map((r) => {
                const rem = remaining(r);
                const invalid = r.selected && !rowValid(r);
                return (
                  <tr key={r.key} className={r.selected ? "bf-selected" : undefined}>
                    <td>
                      <input
                        type="checkbox"
                        checked={r.selected}
                        onClick={(e) => (shiftRef.current = (e as React.MouseEvent).shiftKey)}
                        onChange={() => handleCheck(r)}
                      />
                    </td>
                    <td>{r.date}</td>
                    <td>
                      <input
                        value={r.payee}
                        placeholder="—"
                        onChange={(e) => patchRow(r.key, { payee: e.target.value })}
                        style={{ width: "100%" }}
                      />
                    </td>
                    <td>
                      <input
                        value={r.description}
                        onChange={(e) => patchRow(r.key, { description: e.target.value })}
                        style={{ width: "100%" }}
                      />
                      {r.posted || r.deleted || r.bankMemo || r.ruleName ? (
                        <div style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 3, flexWrap: "wrap" }}>
                          {r.ruleName ? (
                            <span
                              className="pill"
                              style={{ background: r.ruleAutoPost ? "#dceafe" : "#e2efe0", color: r.ruleAutoPost ? "#1c4b82" : "#1c5a2e" }}
                              title={r.ruleAutoPost ? "Matched an auto-post rule" : "Matched a rule"}
                            >
                              ⚙ {r.ruleName}{r.ruleAutoPost ? " · auto-post" : ""}
                            </span>
                          ) : null}
                          {r.posted ? (
                            <a
                              className="pill"
                              href={
                                `/?entity=${encodeURIComponent(entityId)}` +
                                `&tab=Ledger&account=${encodeURIComponent(r.postedAccount || source)}` +
                                `&tx=${encodeURIComponent(r.postedTxId)}`
                              }
                              target="_blank"
                              rel="noopener noreferrer"
                              style={{ background: "#fbead0", color: "#8a5a00", textDecoration: "none" }}
                              title="Open this posted transaction in the Ledger (new tab) to view or edit it"
                            >
                              already posted ↗
                            </a>
                          ) : null}
                          {r.deleted ? (
                            <span className="pill" style={{ background: "#f3d7d7", color: "#8a1c1c" }} title="You removed a matching row from the queue before">
                              previously deleted
                            </span>
                          ) : null}
                          {r.bankMemo ? (
                            <span className="muted" style={{ fontSize: 11 }} title={r.bankMemo}>
                              🏦 {r.bankMemo.length > 40 ? r.bankMemo.slice(0, 40) + "…" : r.bankMemo}
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                    </td>
                    <td>
                      <input
                        value={r.ref}
                        placeholder="—"
                        onChange={(e) => patchRow(r.key, { ref: e.target.value })}
                        style={{ width: "100%" }}
                      />
                    </td>
                    <td className="amount" style={r.amountCents < 0 ? { color: "#b3261e" } : undefined}>
                      {money(r.amountCents)}
                    </td>
                    <td>
                      {r.splits.map((s) => (
                        <div key={s.key} style={{ display: "flex", gap: 4, alignItems: "center", marginBottom: r.splits.length > 1 ? 4 : 0 }}>
                          <select
                            value={s.category}
                            onChange={(e) => setSplit(r.key, s.key, { category: e.target.value })}
                            style={{ flex: 1, minWidth: 0 }}
                          >
                            {categoryAccounts.map((a) => (
                              <option key={a} value={a}>
                                {a}
                              </option>
                            ))}
                          </select>
                          {r.splits.length > 1 ? (
                            <>
                              <input
                                type="number"
                                step="0.01"
                                value={s.amount}
                                placeholder="0.00"
                                onChange={(e) => setSplit(r.key, s.key, { amount: e.target.value })}
                                style={{ width: 88, textAlign: "right" }}
                              />
                              <button className="danger" title="Remove split" onClick={() => removeSplit(r.key, s.key)} style={{ padding: "2px 7px", minHeight: 0 }}>
                                ×
                              </button>
                            </>
                          ) : null}
                        </div>
                      ))}
                      <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 4 }}>
                        <button onClick={() => addSplit(r.key)} style={{ padding: "2px 8px", minHeight: 0, fontSize: 12 }}>
                          + Split
                        </button>
                        {r.splits.length > 1 ? (
                          <span className="muted" style={{ fontSize: 11, color: rem !== 0 ? "#b3261e" : "var(--accent)" }}>
                            {rem === 0 ? "balanced ✓" : "remaining " + money(rem)}
                          </span>
                        ) : null}
                        {invalid && r.splits.length === 1 ? (
                          <span className="muted" style={{ fontSize: 11, color: "#b3261e" }}>needs a category</span>
                        ) : null}
                      </div>
                    </td>
                    <td className="amount">
                      <button
                        className="danger"
                        title="Remove this row from the queue (remembered so future imports flag it)"
                        onClick={() => deleteRow(r)}
                        style={{ padding: "2px 8px", minHeight: 0 }}
                      >
                        ✕
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
          {rows.length ? (
            <tfoot>
              <tr style={{ fontWeight: 600 }}>
                <td colSpan={5} style={{ textAlign: "right" }}>
                  Shown: {visibleRows.length} · Money in {money(moneyIn)} · Money out {money(moneyOut)}
                </td>
                <td className="amount">{money(moneyIn + moneyOut)}</td>
                <td></td>
                <td></td>
              </tr>
            </tfoot>
          ) : null}
        </table>

        <div
          style={{
            display: "flex",
            gap: 8,
            marginTop: 14,
            alignItems: "center",
            flexWrap: "wrap",
            justifyContent: "flex-end",
          }}
        >
          {invalidNote()}
          {rows.length ? (
            <button onClick={clearAll} disabled={pending}>
              Clear feed
            </button>
          ) : null}
          {postButton()}
        </div>
      </div>

      {showRules ? (
        <BankRulesManager
          entityId={entityId}
          accounts={accounts}
          sourceAccounts={sourceAccounts}
          initialRules={rules}
          onClose={() => setShowRules(false)}
          onSaved={(next) => {
            setRules(next);
            applyRules(next);
          }}
        />
      ) : null}
    </div>
  );
}
