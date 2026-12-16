"""License-aware ingest of English correction corpora into JSONL training data.

Only permissively licensed text is kept. The GitHub Typo Corpus carries each
contributing repository's text, so a repository needs an explicit allowed
license in ``repoLicenses`` (or in ``.cache/datasets/corrections/repo-licenses.json``);
unknown repository licenses are dropped. WikEd is a CC BY-SA 3.0 corpus.

Archives are pinned by SHA-256 in
``training/datasets/corrections-manifest.json``. Ingestion refuses to continue
when downloaded bytes do not match the pinned hash, and records a source as
unavailable (instead of fabricating data) when it cannot be reached.
"""

import argparse
import gzip
import hashlib
import json
import re
from collections import Counter
from difflib import SequenceMatcher
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
MANIFEST_PATH = ROOT / "training/datasets/corrections-manifest.json"
CACHE_REL = Path(".cache/datasets/corrections")
DOWNLOAD_TIMEOUT_SECONDS = 120
USER_AGENT = "Linguorithm-reproducible-training/1.0"
TOKEN_PATTERN = re.compile(r"\w+|[^\w\s]")
NEGATIONS = frozenset(
    [
        "no",
        "not",
        "never",
        "none",
        "nothing",
        "nobody",
        "neither",
        "nor",
        "nowhere",
        "cannot",
        "can't",
        "don't",
        "doesn't",
        "didn't",
        "isn't",
        "aren't",
        "wasn't",
        "weren't",
        "won't",
        "wouldn't",
        "shouldn't",
        "couldn't",
        "hasn't",
        "haven't",
        "hadn't",
    ]
)
NUMBER_WORDS = frozenset(
    [
        "zero",
        "one",
        "two",
        "three",
        "four",
        "five",
        "six",
        "seven",
        "eight",
        "nine",
        "ten",
        "eleven",
        "twelve",
        "thirteen",
        "fourteen",
        "fifteen",
        "sixteen",
        "seventeen",
        "eighteen",
        "nineteen",
        "twenty",
        "thirty",
        "forty",
        "fifty",
        "sixty",
        "seventy",
        "eighty",
        "ninety",
        "hundred",
        "thousand",
        "million",
        "billion",
    ]
)


class SourceUnavailable(RuntimeError):
    """The pinned archive could not be fetched from any configured URL."""


class UnpinnedSource(RuntimeError):
    """The archive has no SHA-256 yet; --update-manifest must record one first."""


class HashMismatch(ValueError):
    """Downloaded bytes differ from the pinned SHA-256; ingestion must stop."""


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def read_manifest(path=MANIFEST_PATH):
    manifest = json.loads(Path(path).read_text(encoding="utf-8"))
    if manifest.get("id") != "correction-corpora-ingest-v1":
        raise ValueError("Unexpected corrections manifest identity")
    if not manifest.get("sources"):
        raise ValueError("Corrections manifest has no sources")
    return manifest


def write_manifest(manifest, path=MANIFEST_PATH):
    path = Path(path)
    data = json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(data, encoding="utf-8", newline="\n")
    temporary.replace(path)


def normalize_repo(repo):
    """Normalize a repository URL so license lookups are case-insensitive."""
    return (repo or "unknown-repo").strip().rstrip("/").removesuffix(".git").lower()


def load_repo_licenses(cache_dir, manifest):
    """Merge manifest licenses with an optional local cache file."""
    licenses = {
        normalize_repo(repo): license_id
        for repo, license_id in (manifest.get("repoLicenses") or {}).items()
    }
    override = Path(cache_dir) / "repo-licenses.json"
    if override.is_file():
        local = json.loads(override.read_text(encoding="utf-8"))
        licenses.update({normalize_repo(repo): lic for repo, lic in local.items()})
    return licenses


def allowed_licenses(manifest):
    policy = manifest.get("licensePolicy") or {}
    return set(policy.get("repoAllowed") or []) | set(policy.get("sourceAllowed") or [])


def license_allowed(license_id, allowed):
    return bool(license_id) and license_id in allowed


def tokenize_with_offsets(text):
    return [
        (match.group(), match.start(), match.end())
        for match in TOKEN_PATTERN.finditer(text)
    ]


def align_edits(source, target):
    """Align tokens and return character-offset edits plus the token counts."""
    source_tokens = tokenize_with_offsets(source)
    target_tokens = tokenize_with_offsets(target)
    matcher = SequenceMatcher(
        None,
        [token for token, _, _ in source_tokens],
        [token for token, _, _ in target_tokens],
        autojunk=False,
    )
    edits = []
    for tag, start_i, end_i, start_j, end_j in matcher.get_opcodes():
        if tag == "equal":
            continue
        start = (
            source_tokens[start_i][1] if start_i < len(source_tokens) else len(source)
        )
        end = source_tokens[end_i - 1][2] if end_i > start_i else start
        target_start = (
            target_tokens[start_j][1] if start_j < len(target_tokens) else len(target)
        )
        target_end = target_tokens[end_j - 1][2] if end_j > start_j else target_start
        edits.append(
            {
                "start": start,
                "end": end,
                "expected": source[start:end],
                "replacement": target[target_start:target_end],
            }
        )
    return edits, len(source_tokens), len(target_tokens)


def edit_token_count(edit):
    return max(
        len(TOKEN_PATTERN.findall(edit["expected"])),
        len(TOKEN_PATTERN.findall(edit["replacement"])),
    )


def is_number_token(token):
    return any(character.isdigit() for character in token) or token in NUMBER_WORDS


def entity_tokens(text):
    """Capitalized words after the first token, as a cheap named-entity proxy.

    shortcut: first-token named entities are not detected, add a real NER model
    if the corpus needs that precision.
    """
    tokens = TOKEN_PATTERN.findall(text)
    return [
        token.casefold()
        for index, token in enumerate(tokens)
        if index > 0 and token[:1].isupper() and token.isalpha()
    ]


def meaning_change(source, target):
    """Return the changed meaning-bearing category, if any."""
    source_tokens = [token.casefold() for token in TOKEN_PATTERN.findall(source)]
    target_tokens = [token.casefold() for token in TOKEN_PATTERN.findall(target)]
    if Counter(t for t in source_tokens if is_number_token(t)) != Counter(
        t for t in target_tokens if is_number_token(t)
    ):
        return "number"
    if Counter(t for t in source_tokens if t in NEGATIONS) != Counter(
        t for t in target_tokens if t in NEGATIONS
    ):
        return "negation"
    if Counter(entity_tokens(source)) != Counter(entity_tokens(target)):
        return "entity"
    return None


def normalize_source(text):
    return " ".join(text.casefold().split())


def read_text_lines(path):
    with Path(path).open("rb") as handle:
        magic = handle.read(2)
    opener = gzip.open if magic == b"\x1f\x8b" else open
    with opener(path, "rt", encoding="utf-8") as handle:
        yield from handle


def parse_wdiff(line):
    """Turn a WikEd wdiff line into its original and corrected sentences."""
    source_parts, target_parts = [], []
    index = 0
    while index < len(line):
        if line.startswith("{+", index):
            end = line.find("+}", index + 2)
            if end < 0:
                raise ValueError("Unterminated WikEd insertion marker")
            target_parts.append(line[index + 2 : end])
            index = end + 2
        elif line.startswith("[-", index):
            end = line.find("-]", index + 2)
            if end < 0:
                raise ValueError("Unterminated WikEd deletion marker")
            source_parts.append(line[index + 2 : end])
            index = end + 2
        else:
            source_parts.append(line[index])
            target_parts.append(line[index])
            index += 1
    return "".join(source_parts), "".join(target_parts)


def wiked_origin(line, current):
    match = re.search(r"(?:page_)?title:\s*([^,]+)", line)
    return match.group(1).strip() if match else current


def iter_github_typo_corpus(source, archive_path, *, repo_licenses):
    with gzip.open(archive_path, "rt", encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, start=1):
            if not line.strip():
                continue
            try:
                commit = json.loads(line)
            except json.JSONDecodeError as error:
                raise ValueError(
                    f"Malformed GitHub Typo Corpus JSON on line {line_number}"
                ) from error
            origin = normalize_repo(commit.get("repo"))
            license_id = repo_licenses.get(origin)
            for edit in commit.get("edits") or []:
                src = edit.get("src") or {}
                tgt = edit.get("tgt") or {}
                language = (
                    "en" if src.get("lang") == tgt.get("lang") == "eng" else "other"
                )
                yield {
                    "source": src.get("text") or "",
                    "target": tgt.get("text") or "",
                    "language": language,
                    "license": license_id,
                    "origin": origin,
                }


def iter_wiked(source, archive_path, *, repo_licenses):
    origin = "wiked:unknown-page"
    for line in read_text_lines(archive_path):
        if line.startswith("#"):
            origin = wiked_origin(line, origin)
            continue
        if not line.strip():
            continue
        source_text, target_text = parse_wdiff(line.rstrip("\n"))
        yield {
            "source": source_text,
            "target": target_text,
            "language": "en",
            "license": source.get("license"),
            "origin": origin,
        }


ADAPTERS = {
    "github-typo-corpus": iter_github_typo_corpus,
    "wiked": iter_wiked,
}


def iter_source(source, archive_path, *, repo_licenses):
    adapter = ADAPTERS.get(source.get("format"))
    if adapter is None:
        raise ValueError(f"Unknown corrections source format: {source.get('format')!r}")
    return adapter(source, archive_path, repo_licenses=repo_licenses)


def build_record(raw, *, allowed, max_edit_tokens):
    """Filter one raw record; return (record, None) or (None, drop reason)."""
    if raw["language"] != "en":
        return None, "not-english"
    if not raw.get("license"):
        return None, "license-unknown"
    if not license_allowed(raw["license"], allowed):
        return None, "license-not-allowed"
    source, target = raw["source"], raw["target"]
    if source == target:
        return None, "no-change"
    edits, _, _ = align_edits(source, target)
    if not edits:
        return None, "no-change"
    if any(edit_token_count(edit) > max_edit_tokens for edit in edits):
        return None, "edit-too-long"
    change = meaning_change(source, target)
    if change:
        return None, f"meaning-{change}"
    return {
        "source": source,
        "target": target,
        "edits": edits,
        "language": "en",
        "license": raw["license"],
        "origin": raw["origin"],
    }, None


def split_for_origin(origin, seed, dev_percent):
    """Deterministically assign a whole origin to one split."""
    digest = hashlib.sha256(f"{seed}:{origin}".encode()).hexdigest()
    bucket = int(digest[:8], 16) % 100
    return "dev" if bucket < dev_percent else "train"


def assemble(records, *, limits):
    """Deduplicate, cap each origin, and split by origin."""
    seen = set()
    per_origin = Counter()
    train, dev = [], []
    duplicates = capped = 0
    for record in records:
        key = normalize_source(record["source"])
        if key in seen:
            duplicates += 1
            continue
        seen.add(key)
        origin = record["origin"]
        if per_origin[origin] >= limits["maxRecordsPerOrigin"]:
            capped += 1
            continue
        per_origin[origin] += 1
        split = split_for_origin(origin, limits["seed"], limits["devPercent"])
        (dev if split == "dev" else train).append(record)
    return train, dev, {"duplicates": duplicates, "originCap": capped}


def archive_name(source, url):
    return source.get("archiveFile") or Path(urlparse(url).path).name or "archive.bin"


def download_verified(
    urls,
    destination,
    expected_sha256,
    *,
    opener=urlopen,
    timeout=DOWNLOAD_TIMEOUT_SECONDS,
):
    """Download the first reachable URL and accept it only if the hash matches."""
    destination = Path(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    errors = []
    for url in urls:
        request = Request(url, headers={"User-Agent": USER_AGENT})
        try:
            with opener(request, timeout=timeout) as response:
                data = response.read()
        except (HTTPError, URLError, TimeoutError, ConnectionError, OSError) as error:
            errors.append(f"{url}: {error}")
            continue
        actual = sha256_bytes(data)
        if expected_sha256 and actual != expected_sha256:
            raise HashMismatch(
                f"Pinned source hash mismatch for {destination.name}: "
                f"expected {expected_sha256}, got {actual}. Refusing to proceed."
            )
        temporary = destination.with_name(destination.name + ".download")
        temporary.write_bytes(data)
        temporary.replace(destination)
        return data, url
    raise SourceUnavailable("; ".join(errors) or "no archive URL configured")


def fetch_source(source, cache_dir, *, opener, update_manifest):
    """Return (archive path, bytes, fetched from) for a source or raise."""
    urls = [url for url in [source.get("url"), *(source.get("mirrors") or [])] if url]
    if not urls:
        page = source.get("sourcePage")
        raise SourceUnavailable(
            "no public archive URL is configured"
            + (f" (source page: {page})" if page else "")
        )
    archive_path = Path(cache_dir) / "raw" / archive_name(source, urls[0])
    expected = source.get("sha256")
    if archive_path.is_file():
        data = archive_path.read_bytes()
        if expected and sha256_bytes(data) == expected:
            return archive_path, data, "cache"
        if expected:
            raise HashMismatch(
                f"Cached archive {archive_path.name} does not match its pinned SHA-256. "
                "Move it aside and rerun ingestion."
            )
        if not update_manifest:
            raise UnpinnedSource(
                "the cached archive has no pinned SHA-256; run --update-manifest"
            )
    if not expected and not update_manifest:
        raise UnpinnedSource(
            "the archive SHA-256 is not pinned; run --update-manifest after a trusted download"
        )
    data, url = download_verified(urls, archive_path, expected, opener=opener)
    return archive_path, data, url


def set_status(source, status, reason):
    changed = (
        source.get("status") != status or source.get("unavailableReason") != reason
    )
    source["status"] = status
    if reason is None:
        source.pop("unavailableReason", None)
    else:
        source["unavailableReason"] = reason
    return changed


def write_jsonl(path, records):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    with temporary.open("w", encoding="utf-8", newline="\n") as handle:
        for record in records:
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")
    temporary.replace(path)


def write_summary(path, summary):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(
        json.dumps(summary, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
        newline="\n",
    )
    temporary.replace(path)


def ingest(
    root=ROOT,
    manifest_path=MANIFEST_PATH,
    *,
    opener=urlopen,
    update_manifest=False,
):
    root = Path(root).resolve()
    manifest_path = Path(manifest_path).resolve()
    manifest = read_manifest(manifest_path)
    cache_dir = (root / CACHE_REL).resolve()
    if not cache_dir.is_relative_to(root):
        raise ValueError("Corrections cache escapes the project directory")
    allowed = allowed_licenses(manifest)
    limits = manifest["limits"]
    repo_licenses = load_repo_licenses(cache_dir, manifest)
    gathered = []
    source_reports = {}
    manifest_changed = update_manifest
    for source_id, source in manifest["sources"].items():
        dropped = Counter()
        licenses = Counter()
        records_read = records_kept = 0
        try:
            archive_path, data, fetched_from = fetch_source(
                source, cache_dir, opener=opener, update_manifest=update_manifest
            )
        except SourceUnavailable as error:
            reason = str(error).split("; ", 1)[0][:200]
            manifest_changed |= set_status(source, "unavailable", reason)
            source_reports[source_id] = {
                "status": "unavailable",
                "reason": str(error),
            }
            continue
        except UnpinnedSource as error:
            manifest_changed |= set_status(source, "unpinned", str(error))
            source_reports[source_id] = {"status": "unpinned", "reason": str(error)}
            continue
        manifest_changed |= set_status(source, "available", None)
        if update_manifest:
            source["sha256"] = sha256_bytes(data)
            source["archiveBytes"] = len(data)
            source["downloadedFrom"] = fetched_from
        for raw in iter_source(source, archive_path, repo_licenses=repo_licenses):
            records_read += 1
            record, reason = build_record(
                raw, allowed=allowed, max_edit_tokens=limits["maxEditTokens"]
            )
            if record is None:
                dropped[reason] += 1
                continue
            records_kept += 1
            licenses[record["license"]] += 1
            gathered.append(record)
        source_reports[source_id] = {
            "status": "available",
            "archiveSha256": sha256_bytes(data),
            "archiveBytes": len(data),
            "fetchedFrom": fetched_from,
            "recordsRead": records_read,
            "recordsKept": records_kept,
            "dropped": dict(sorted(dropped.items())),
            "licenses": dict(sorted(licenses.items())),
        }
    if manifest_changed:
        write_manifest(manifest, manifest_path)
    train, dev, extras = assemble(gathered, limits=limits)
    write_jsonl(cache_dir / "train.jsonl", train)
    write_jsonl(cache_dir / "dev.jsonl", dev)
    combined_dropped = Counter()
    combined_licenses = Counter()
    for report in source_reports.values():
        combined_dropped.update(report.get("dropped") or {})
        combined_licenses.update(report.get("licenses") or {})
    summary = {
        "format": "linguorithm-corrections-summary-v1",
        "sources": source_reports,
        "combined": {
            "recordsRead": sum(
                report.get("recordsRead", 0) for report in source_reports.values()
            ),
            "recordsKept": len(train) + len(dev),
            "dropped": dict(sorted(combined_dropped.items())),
            "duplicates": extras["duplicates"],
            "originCap": extras["originCap"],
        },
        "splits": {
            "train": len(train),
            "dev": len(dev),
            "trainOrigins": len({record["origin"] for record in train}),
            "devOrigins": len({record["origin"] for record in dev}),
        },
        "licenses": dict(sorted(combined_licenses.items())),
        "files": {
            "train": str(cache_dir / "train.jsonl"),
            "dev": str(cache_dir / "dev.jsonl"),
        },
    }
    write_summary(cache_dir / "summary.json", summary)
    return summary


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--update-manifest",
        action="store_true",
        help="record SHA-256 hashes after a fresh, trusted download",
    )
    args = parser.parse_args(argv)
    summary = ingest(update_manifest=args.update_manifest)
    print(json.dumps(summary, ensure_ascii=False, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
