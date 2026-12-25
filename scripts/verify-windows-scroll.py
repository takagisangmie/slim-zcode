"""Compare captures from profile-windows-tui.py EXE wheel zones decstbm."""
import json
from pathlib import Path
import sys


def load(path):
    rows = {}
    for line in Path(path).read_text(encoding="utf-8-sig").splitlines():
        name, _, text = line.partition(" ")
        if name == "Wire":
            record = json.loads(text)
            rows[record["zone"], record["phase"]] = record
        elif name in ("realUp", "realDown", "fastUp", "fastDown"):
            data = json.loads(text)
            row = rows[data["zone"], name]
            assert data["wheel"] == (30 if name.startswith("real") else 40), data
            assert data["bytes"] == row["bytes"] and row["frames"] > 0
            assert (data["lines"] > 0) == name.endswith("Up")
            row.update(js=data["total"], lines=data["lines"])
    return rows


def compare(before, after):
    print("| Workload | Input | Lines | Frames | Bytes/frame | CJK/frame | Hardware hits | JS ms | Tail ms |")
    print("|---|---|---|---|---|---|---|---|---|")
    for zone in ("cjk_plain", "report", "multi", "bash", "sidebar"):
        for name in ("realUp", "realDown", "fastUp", "fastDown"):
            a, b = before[zone, name], after[zone, name]
            assert not a["alt"] and b["alt"] and not a["hits"]
            def pair(key):
                if key in ("bytes", "cjk"):
                    return " → ".join(f"{x[key]/x['frames']:.1f}" for x in (a,b))
                return f"{a[key]} → {b[key]}"
            print("|", zone, "|", name, "|",
                  " | ".join(pair(k) for k in ("lines","frames","bytes","cjk","hits","js","tail")), "|")
            if zone in ("report", "cjk_plain") and name.startswith("real"):
                assert b["hits"] > 0
                for metric, limit in (("bytes", .65), ("cjk", .70)):
                    reduction = 1 - (b[metric] / b["frames"]) / (a[metric] / a["frames"])
                    assert reduction >= limit, (zone, name, metric, reduction)
    print("\nPASS all 20 comparisons and both directions of the CJK and byte reduction gates.")


if __name__ == "__main__":
    compare(load(sys.argv[1]), load(sys.argv[2]))
