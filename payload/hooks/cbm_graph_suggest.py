"""Turn a code-search pattern into a ready-to-run CBM graph call.

Shared by cbm-bash-search-gate and cbm-search-graph-hint. A ready call with the
symbol and project filled in gets followed; a generic "consider trace_path" does not
(the hint was followed ~8% of the time, 0/6 in the 2026-11-14 eval).
"""
import re

IDENT = r"[A-Za-z_$][A-Za-z0-9_$]*"


def _unescape(pat):
    return re.sub(r"\\(.)", r"\1", pat)


def suggest(pattern, project=None):
    """Return a one-line suggestion, or None when the pattern is plain text search."""
    if not pattern or pattern.count("|") >= 3:
        return None
    p = _unescape(pattern.strip())
    proj = f', project="{project}"' if project else ""

    m = re.search(r"\b(implements|extends)\s+(" + IDENT + ")", p)
    if m:
        name = m.group(2)
        return (f'implementations/subclasses of {name}: query_graph(query="MATCH (a)-[:IMPLEMENTS|INHERITS]->(b) '
                f"WHERE b.name = '{name}' RETURN a.name, a.file_path\"{proj})")
    m = re.search(r"\b(class|interface|trait|enum|type)\s+([A-Z][A-Za-z0-9_$]*)", p)
    if m:
        name = m.group(2)
        return (f'definition of {name}: search_graph(name_pattern="{name}"{proj}); its implementations/subclasses: '
                f"query_graph(query=\"MATCH (a)-[:IMPLEMENTS|INHERITS]->(b) WHERE b.name = '{name}' "
                f"RETURN a.name, a.file_path\"{proj})")
    m = re.search(r"\bfrom\b(.*)", p) or re.search(r"\b(?:import|require)\b.*?['\"]([^'\"]+)", p)
    if m:
        mod = re.sub(r"^[\s'\"`.*?+()\[\]]+", "", m.group(1)).split("'")[0].split('"')[0].strip()
        mod = re.sub(r"\.(ts|tsx|js|jsx|mjs|cjs|vue)$", "", re.sub(r"^[@~]/", "", mod))
        if len(mod) >= 3 and ("/" in mod or re.search(r"""\bfrom\s*\S*['"]""", p)):
            return (f'importers of {mod}: query_graph(query="MATCH (a)-[:IMPORTS]->(b) '
                    f"WHERE b.file_path CONTAINS '{mod}' RETURN DISTINCT a.file_path\"{proj})")
    m = re.search(r"(?:^|[.\s>:])(" + IDENT + r")\s*\(", p)
    if m and len(m.group(1)) >= 3:
        name = m.group(1)
        return (f'callers of {name}: trace_path(function_name="{name}", direction="inbound"{proj}) '
                f"(depth=3 adds indirect callers; get_code_snippet on a caller shows the call's arguments)")
    if re.fullmatch(r"[A-Z][a-z][A-Za-z0-9_$]{2,}", p):
        # trace_path on a class returns 0 callers, and this Cypher dialect cannot join the
        # class to its module in one query, so users of a class take two calls.
        return (f'class {p}: search_graph(name_pattern="^{p}$"{proj}) gives its file; its users: '
                f"query_graph(query=\"MATCH (a)-[:IMPORTS]->(b) WHERE b.file_path = '<that file>' "
                f"RETURN DISTINCT a.file_path\"{proj})")
    if re.fullmatch(r"[a-z_$][A-Za-z0-9_$]{3,}", p) and re.search(r"[a-z][A-Z]", p):
        return (f'symbol {p}: trace_path(function_name="{p}", direction="inbound"{proj}) for its '
                f'callers, search_graph(name_pattern="{p}"{proj}) for its definition')
    return None
