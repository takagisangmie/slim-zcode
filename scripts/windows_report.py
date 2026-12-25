"""Matched scroll workloads for profile-windows-tui.py EXE wheel zones."""
import sys


def report(offset):
    blocks = ["我查看了 runs/ 下的 207 份 report.json……98-APK 全量 Campaign（v1.1.0/v1.2.0） 2,354 原始 → 1,792 去重 findings"]
    for i in range(12):
        section = i + 1 + offset
        rows = [
            "| 指标 | 数值 |",
            "| --- | --- |",
            "| 98-APK 全量 Campaign（v1.1.0/v1.2.0） | 2,354 原始 → 1,792 去重 findings |",
            "| tier1_verified（高可信） | 38 |",
            "| 人工确认的真实代码级缺陷 | 10 类（见下表），另有 2 个 v1.2.0 新确认 |",
        ]
        for j in range(11):
            rows.append(f"| 分组 {section}-{j}：**已复核**记录 | 原始 {i*20+j+50} → 去重 {j+12}，来源 `report.json` |")
        blocks.append(("\n".join([
            "## 一、总体数量" if i == 0 else f"## {section}、分组汇总与重复项分析",
            "", "这部分按**去重后的记录**计数。不同版本可能出现相同的结果，需要依据文件路径、行号和具体改动逐一核对。",
            "", *rows, "",
            "- 已经在两个版本上人工复核了相同路径与相同位置的报告。",
            "- 对照 `runs/` 目录中的原始结果，分别列出覆盖范围和遗漏项。",
            "- **注意**：全角标点（括号、引号）、数字与英文路径混排时仍应原样显示。",
            "", "本组的具体结果如上，下一节继续检查剩余的样本与合计数。"
        ])))
    return dict(role="agent", content="\n\n".join(blocks))


def fixtures():
    cards = []
    for i in range(44):
        output = "\n".join(f"-rw-r--r-- 1 user staff   {i*200+j:5} Dec 24 12:{i:02} report-{i}-{j}.json" for j in range(8))
        cards.append(dict(role="agent",content="",parts=[dict(type="tool",toolName="Bash",
            title="Bash ls -la",toolCallId=f"ls_{i}",status="completed",detailLines=["ls -la runs/"],output=output)]))
    if "decstbm" in sys.argv:
        import random
        rng = random.Random(20261225)
        chars = "我查看了报告全量原始去重指标数值分组汇总与重复项分析人工确认的真实代码级缺陷检查样本合计不同版本需要依据文件路径逐一核对"
        lines = ["".join(rng.choices(chars,k=88)) for _ in range(200)]
        yield "cjk_plain",[dict(role="agent",content="  \n".join(lines))]
        yield "sidebar",[report(0)]
    for name, messages in (("bash",cards),("report",[report(0)]),("multi",[report(i*12) for i in range(3)])):
        if "report-only" not in sys.argv or name=="report":
            yield name,messages
