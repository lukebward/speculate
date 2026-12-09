#!/usr/bin/env python3
"""Summarize suite.py results: per-workflow OFF/ON medians, served/wasted, text match."""
import json, statistics as st, sys

SERVED_MS = 50  # calls faster than this were served from a ready prefetch
recs = [json.loads(l) for l in open(sys.argv[1]) if l.strip()]
S = [r for r in recs if r.get("kind") == "session"]
D = {r["wf"]: r for r in recs if r.get("kind") == "spec_delta"}
mcp = lambda r: [c for c in r["calls"] if c["tool"].startswith("mcp__")]
med = lambda xs: st.median(xs) if xs else float("nan")
pct = lambda a, b: f"{(b - a) / a * 100:+.0f}%" if a and a == a and b == b else "n/a"

order = list(dict.fromkeys(r["wf"] for r in S))
rows = []
print(f"{'workflow':17} {'group':9} {'MCP wait OFF→ON (ms)':>26} {'follow-up wait OFF→ON':>24} {'wall OFF→ON (s)':>18} {'ready':>5} {'srv/str/wst':>11} {'match':>6} {'err':>3}")
for wf in order:
    rs = [r for r in S if r["wf"] == wf]
    grp = rs[0]["group"]
    held = [r for r in rs if r["phase"] == "held"]
    d = D.get(wf, {})
    errs = sum(c["error"] for r in rs for c in mcp(r))
    if not held:  # adversarial: ON only
        ready = sum(1 for r in rs for c in mcp(r) if c["ms"] < SERVED_MS)
        print(f"{wf:17} {grp:9} {'(ON only)':>26} {'':>24} {'':>18} {ready:5} {d.get('served',0):>3}/{d.get('started',0):>3}/{d.get('wasted',0):>3} {'':>6} {errs:3}")
        rows.append({**d, "wf": wf, "group": grp, "adv": True, "ready": ready, "errors": errs}); continue
    off = [r for r in held if not r["on"]]; on = [r for r in held if r["on"]]
    tw = lambda rr: med([sum(c["ms"] for c in mcp(r)) for r in rr])
    fu = lambda rr: med([c["ms"] for r in rr for c in mcp(r)[1:]])  # calls after the first
    wall = lambda rr: med([r["wall_s"] for r in rr])
    ready = sum(1 for r in on for c in mcp(r) if c["ms"] < SERVED_MS)
    match = tot = 0  # served ON result text vs the same call's fresh OFF result
    for r in on:
        partner = next((o for o in off if o["target"] == r["target"]), None)
        if not partner: continue
        offmap = {(c["tool"], json.dumps(c["input"], sort_keys=True)): c["sha"] for c in mcp(partner)}
        for c in mcp(r):
            if c["ms"] < SERVED_MS:
                k = (c["tool"], json.dumps(c["input"], sort_keys=True))
                if k in offmap: tot += 1; match += offmap[k] == c["sha"]
    a, b = tw(off), tw(on); fa, fb = fu(off), fu(on); wa, wb = wall(off), wall(on)
    print(f"{wf:17} {grp:9} {a:8.0f} → {b:6.0f} ({pct(a,b):>5}) {fa:8.0f} → {fb:6.0f} ({pct(fa,fb):>5}) {wa:6.1f} → {wb:5.1f} {ready:5} "
          f"{d.get('served',0):>3}/{d.get('started',0):>3}/{d.get('wasted',0):>3} {f'{match}/{tot}':>6} {errs:3}")
    rows.append(dict(wf=wf, group=grp, n_pairs=len(on), mcp_wait_off=a, mcp_wait_on=b, followup_off=fa, followup_on=fb,
                     wall_off=wa, wall_on=wb, ready_on=ready, served=d.get("served"), started=d.get("started"),
                     wasted=d.get("wasted"), text_match=match, text_compared=tot, errors=errs))
cost = sum(r.get("cost") or 0 for r in S)
print(f"\nsessions={len(S)} cost=${cost:.2f} failed={sum(not r['ok'] for r in S)}")
json.dump(rows, open(sys.argv[1].replace(".jsonl", ".summary.json"), "w"), indent=1)
