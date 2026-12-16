"""Offline tests for the license-aware correction-corpus ingest."""

import gzip
import hashlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from urllib.error import URLError

try:
    from training.ingest_corrections import (
        CACHE_REL,
        HashMismatch,
        align_edits,
        assemble,
        download_verified,
        ingest,
        license_allowed,
        meaning_change,
        parse_wdiff,
        split_for_origin,
    )
except ImportError:  # running from inside the training directory
    from ingest_corrections import (
        CACHE_REL,
        HashMismatch,
        align_edits,
        assemble,
        download_verified,
        ingest,
        license_allowed,
        meaning_change,
        parse_wdiff,
        split_for_origin,
    )

DEFAULT_LIMITS = {
    "maxEditTokens": 5,
    "maxRecordsPerOrigin": 100,
    "devPercent": 10,
    "seed": "test-seed",
}


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def read_jsonl(path):
    return [
        json.loads(line) for line in Path(path).read_text(encoding="utf-8").splitlines()
    ]


def github_archive(commits):
    lines = "".join(json.dumps(commit) + "\n" for commit in commits)
    return gzip.compress(lines.encode("utf-8"))


def commit(repo, *edits):
    return {
        "repo": repo,
        "commit": "0" * 40,
        "message": "fix typo",
        "edits": [
            {
                "src": {"text": source, "lang": source_lang},
                "tgt": {"text": target, "lang": target_lang},
            }
            for source, target, source_lang, target_lang in edits
        ],
    }


class FakeResponse(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *exc_info):
        return False


def fake_opener(files):
    def open_url(request, timeout=None):
        url = request.full_url
        if url not in files:
            raise URLError(f"unreachable: {url}")
        return FakeResponse(files[url])

    return open_url


def write_manifest(root, sources, *, repo_licenses=None, limits=None):
    manifest = {
        "id": "correction-corpora-ingest-v1",
        "licensePolicy": {
            "repoAllowed": ["MIT", "BSD-3-Clause", "CC0-1.0"],
            "sourceAllowed": ["CC-BY-SA-3.0"],
        },
        "limits": limits or dict(DEFAULT_LIMITS),
        "repoLicenses": repo_licenses or {},
        "sources": sources,
    }
    path = Path(root) / "training/datasets/corrections-manifest.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return path


def github_source(url="https://example.invalid/corpus.jsonl.gz", sha=None):
    return {
        "name": "GitHub Typo Corpus",
        "url": url,
        "archiveFile": "corpus.jsonl.gz",
        "sha256": sha,
        "license": "per-repository",
        "format": "github-typo-corpus",
        "language": "eng",
        "status": "available",
    }


class IngestTests(unittest.TestCase):
    def run_ingest(
        self,
        root,
        sources,
        files,
        *,
        repo_licenses=None,
        limits=None,
        update_manifest=False,
    ):
        manifest_path = write_manifest(
            root, sources, repo_licenses=repo_licenses, limits=limits
        )
        summary = ingest(
            root=root,
            manifest_path=manifest_path,
            opener=fake_opener(files),
            update_manifest=update_manifest,
        )
        return summary, manifest_path

    def test_hash_mismatch_is_rejected_without_writing_the_archive(self):
        with tempfile.TemporaryDirectory() as directory:
            destination = Path(directory) / "archive.gz"
            with self.assertRaisesRegex(HashMismatch, "Refusing to proceed"):
                download_verified(
                    ["https://example.invalid/archive.gz"],
                    destination,
                    "0" * 64,
                    opener=fake_opener(
                        {"https://example.invalid/archive.gz": b"tampered"}
                    ),
                )
            self.assertFalse(destination.exists())
            self.assertFalse(destination.with_name("archive.gz.download").exists())

    def test_license_filtering_keeps_only_allowed_repositories(self):
        archive = github_archive(
            [
                commit(
                    "https://github.com/Acme/Good",
                    (
                        "The cat sat on teh mat.",
                        "The cat sat on the mat.",
                        "eng",
                        "eng",
                    ),
                ),
                commit(
                    "https://github.com/Acme/Gpl",
                    ("A dog runned fast.", "A dog ran fast.", "eng", "eng"),
                ),
                commit(
                    "https://github.com/Acme/Unknown",
                    ("She go to school.", "She goes to school.", "eng", "eng"),
                ),
            ]
        )
        self.assertTrue(license_allowed("MIT", {"MIT"}))
        self.assertFalse(license_allowed("GPL-3.0", {"MIT"}))
        self.assertFalse(license_allowed(None, {"MIT"}))
        with tempfile.TemporaryDirectory() as directory:
            summary, _ = self.run_ingest(
                Path(directory),
                {"github-typo-corpus": github_source(sha=sha256(archive))},
                {"https://example.invalid/corpus.jsonl.gz": archive},
                repo_licenses={
                    "https://github.com/acme/good": "MIT",
                    "https://github.com/acme/gpl": "GPL-3.0",
                },
            )
            self.assertEqual(summary["combined"]["recordsKept"], 1)
            self.assertEqual(summary["combined"]["dropped"]["license-unknown"], 1)
            self.assertEqual(summary["combined"]["dropped"]["license-not-allowed"], 1)
            self.assertEqual(summary["licenses"], {"MIT": 1})

    def test_duplicate_normalized_sources_are_dropped(self):
        archive = github_archive(
            [
                commit(
                    "https://github.com/Acme/Good",
                    (
                        "The cat sat on teh mat.",
                        "The cat sat on the mat.",
                        "eng",
                        "eng",
                    ),
                    ("The cat sat on teh mat.", "The cat sat on a mat.", "eng", "eng"),
                )
            ]
        )
        with tempfile.TemporaryDirectory() as directory:
            summary, _ = self.run_ingest(
                Path(directory),
                {"github-typo-corpus": github_source(sha=sha256(archive))},
                {"https://example.invalid/corpus.jsonl.gz": archive},
                repo_licenses={"https://github.com/acme/good": "MIT"},
            )
            self.assertEqual(summary["combined"]["recordsKept"], 1)
            self.assertEqual(summary["combined"]["duplicates"], 1)

    def test_meaning_changing_edits_are_rejected(self):
        self.assertEqual(meaning_change("I have 2 cats.", "I have 3 cats."), "number")
        self.assertEqual(
            meaning_change("I do not like it.", "I do like it."), "negation"
        )
        self.assertEqual(meaning_change("We met Alice.", "We met Bob."), "entity")
        self.assertIsNone(
            meaning_change("The cat sat on teh mat.", "The cat sat on the mat.")
        )
        archive = github_archive(
            [
                commit(
                    "https://github.com/Acme/Good",
                    ("I have 2 cats.", "I have 3 cats.", "eng", "eng"),
                    ("We met Alice.", "We met Bob.", "eng", "eng"),
                    (
                        "The cat sat on teh mat.",
                        "The cat sat on the mat.",
                        "eng",
                        "eng",
                    ),
                )
            ]
        )
        with tempfile.TemporaryDirectory() as directory:
            summary, _ = self.run_ingest(
                Path(directory),
                {"github-typo-corpus": github_source(sha=sha256(archive))},
                {"https://example.invalid/corpus.jsonl.gz": archive},
                repo_licenses={"https://github.com/acme/good": "MIT"},
            )
            self.assertEqual(summary["combined"]["recordsKept"], 1)
            self.assertEqual(summary["combined"]["dropped"]["meaning-number"], 1)
            self.assertEqual(summary["combined"]["dropped"]["meaning-entity"], 1)

    def test_non_english_long_and_unchanged_edits_are_dropped(self):
        archive = github_archive(
            [
                commit(
                    "https://github.com/Acme/Good",
                    ("Le chat est ici.", "Le chat est la.", "fra", "fra"),
                    (
                        "one two three four five six",
                        "seven eight nine ten eleven twelve",
                        "eng",
                        "eng",
                    ),
                    ("Same text.", "Same text.", "eng", "eng"),
                )
            ]
        )
        with tempfile.TemporaryDirectory() as directory:
            summary, _ = self.run_ingest(
                Path(directory),
                {"github-typo-corpus": github_source(sha=sha256(archive))},
                {"https://example.invalid/corpus.jsonl.gz": archive},
                repo_licenses={"https://github.com/acme/good": "MIT"},
            )
            self.assertEqual(summary["combined"]["recordsKept"], 0)
            self.assertEqual(summary["combined"]["dropped"]["not-english"], 1)
            self.assertEqual(summary["combined"]["dropped"]["edit-too-long"], 1)
            self.assertEqual(summary["combined"]["dropped"]["no-change"], 1)

    def test_origin_split_keeps_each_origin_on_one_side(self):
        origins = [f"https://github.com/acme/repo{index}" for index in range(40)]
        records = [
            {"source": f"unique sentence {origin} {index}", "origin": origin}
            for origin in origins
            for index in range(3)
        ]
        train, dev, _ = assemble(records, limits=dict(DEFAULT_LIMITS))
        train_origins = {record["origin"] for record in train}
        dev_origins = {record["origin"] for record in dev}
        self.assertFalse(train_origins & dev_origins)
        self.assertTrue(train_origins and dev_origins)
        self.assertEqual(train_origins | dev_origins, set(origins))
        self.assertEqual(
            split_for_origin("https://github.com/acme/repo0", "test-seed", 10),
            split_for_origin("https://github.com/acme/repo0", "test-seed", 10),
        )

    def test_per_origin_volume_is_capped(self):
        records = [
            {
                "source": f"unique sentence {index}",
                "origin": "https://github.com/acme/repo",
            }
            for index in range(5)
        ]
        limits = dict(DEFAULT_LIMITS, maxRecordsPerOrigin=2)
        train, dev, extras = assemble(records, limits=limits)
        self.assertEqual(len(train) + len(dev), 2)
        self.assertEqual(extras["originCap"], 3)

    def test_output_is_deterministic(self):
        archive = github_archive(
            [
                commit(
                    "https://github.com/Acme/Good",
                    (
                        "The cat sat on teh mat.",
                        "The cat sat on the mat.",
                        "eng",
                        "eng",
                    ),
                    ("I has two dogs.", "I have two dogs.", "eng", "eng"),
                )
            ]
        )
        results = []
        for _ in range(2):
            with tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                summary, _ = self.run_ingest(
                    root,
                    {"github-typo-corpus": github_source(sha=sha256(archive))},
                    {"https://example.invalid/corpus.jsonl.gz": archive},
                    repo_licenses={"https://github.com/acme/good": "MIT"},
                )
                results.append(
                    (
                        (root / CACHE_REL / "train.jsonl").read_bytes(),
                        (root / CACHE_REL / "dev.jsonl").read_bytes(),
                        summary["combined"],
                        summary["splits"],
                    )
                )
        self.assertEqual(results[0], results[1])

    def test_unreachable_source_is_marked_and_the_other_continues(self):
        archive = github_archive(
            [
                commit(
                    "https://github.com/Acme/Good",
                    (
                        "The cat sat on teh mat.",
                        "The cat sat on the mat.",
                        "eng",
                        "eng",
                    ),
                )
            ]
        )
        sources = {
            "missing": github_source(
                url="https://example.invalid/missing.gz", sha="1" * 64
            ),
            "github-typo-corpus": github_source(sha=sha256(archive)),
        }
        with tempfile.TemporaryDirectory() as directory:
            summary, manifest_path = self.run_ingest(
                Path(directory),
                sources,
                {"https://example.invalid/corpus.jsonl.gz": archive},
                repo_licenses={"https://github.com/acme/good": "MIT"},
            )
            self.assertEqual(summary["sources"]["missing"]["status"], "unavailable")
            self.assertEqual(summary["combined"]["recordsKept"], 1)
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            self.assertEqual(manifest["sources"]["missing"]["status"], "unavailable")
            self.assertEqual(
                manifest["sources"]["github-typo-corpus"]["status"], "available"
            )

    def test_update_manifest_records_a_fresh_hash(self):
        archive = github_archive(
            [
                commit(
                    "https://github.com/Acme/Good",
                    (
                        "The cat sat on teh mat.",
                        "The cat sat on the mat.",
                        "eng",
                        "eng",
                    ),
                )
            ]
        )
        with tempfile.TemporaryDirectory() as directory:
            _, manifest_path = self.run_ingest(
                Path(directory),
                {"github-typo-corpus": github_source()},
                {"https://example.invalid/corpus.jsonl.gz": archive},
                repo_licenses={"https://github.com/acme/good": "MIT"},
                update_manifest=True,
            )
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            source = manifest["sources"]["github-typo-corpus"]
            self.assertEqual(source["sha256"], sha256(archive))
            self.assertEqual(source["archiveBytes"], len(archive))

    def test_wiked_adapter_parses_wdiff_and_page_metadata(self):
        self.assertEqual(
            parse_wdiff("links [-about-]{+to+} here"),
            ("links about here", "links to here"),
        )
        archive = (
            b"# page_title: Example page, page_id: 1\n"
            b"This page lists {+some+} links [-about-] {+to+} ancient philosophy.\n"
        )
        source = {
            "name": "WikEd",
            "url": "https://example.invalid/wiked.txt",
            "archiveFile": "wiked.txt",
            "sha256": sha256(archive),
            "license": "CC-BY-SA-3.0",
            "format": "wiked",
            "language": "eng",
            "status": "available",
        }
        with tempfile.TemporaryDirectory() as directory:
            summary, _ = self.run_ingest(
                Path(directory),
                {"wiked": source},
                {"https://example.invalid/wiked.txt": archive},
            )
            self.assertEqual(summary["combined"]["recordsKept"], 1)
            self.assertEqual(summary["licenses"], {"CC-BY-SA-3.0": 1})
            records = read_jsonl(Path(directory) / CACHE_REL / "train.jsonl")
            records += read_jsonl(Path(directory) / CACHE_REL / "dev.jsonl")
            self.assertEqual(records[0]["origin"], "Example page")
            self.assertTrue(records[0]["edits"])

    def test_alignment_reports_character_offsets(self):
        edits, source_tokens, target_tokens = align_edits(
            "The cat sat on teh mat.", "The cat sat on the mat."
        )
        self.assertEqual((source_tokens, target_tokens), (7, 7))
        self.assertEqual(len(edits), 1)
        edit = edits[0]
        self.assertEqual(edit["expected"], "teh")
        self.assertEqual(edit["replacement"], "the")
        self.assertEqual("The cat sat on teh mat."[edit["start"] : edit["end"]], "teh")


if __name__ == "__main__":
    unittest.main()
