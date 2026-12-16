# Recipes only launch Node: task orchestration never depends on cmd.exe or Bash.
ifeq ($(OS),Windows_NT)
NODE ?= $(if $(wildcard .tools/node/node.exe),.tools/node/node.exe,node)
else
NODE ?= $(if $(wildcard .tools/node/bin/node),.tools/node/bin/node,node)
endif

.DEFAULT_GOAL := help
.PHONY: release check-model-release generalization prepare-errors check-classifier-features train-errors train-realec-context test-training ingest-training-data ingest-realec evaluate-realec train-ranker evaluate-baseline evaluate-parser-beam evaluate-parser-beam-test package-models package-release-models evaluate-quantization seal-syntax-model seal-classifier-model
release check-model-release generalization prepare-errors check-classifier-features train-errors train-realec-context test-training ingest-training-data ingest-realec evaluate-realec train-ranker evaluate-baseline evaluate-parser-beam evaluate-parser-beam-test package-models package-release-models evaluate-quantization seal-syntax-model seal-classifier-model:
	"$(NODE)" scripts/task.mjs $@ $(ARGS)
.PHONY: help dev check build build-candidate preview test browser evaluate validate-models content bundle benchmark inspect train lint format typecheck install-pnpm install-browsers install-python benchmark-browser ablation compare models social-preview

help dev check build build-candidate preview test browser evaluate validate-models content bundle benchmark inspect train lint format typecheck install-pnpm install install-browsers install-python benchmark-browser ablation compare models social-preview:
	"$(NODE)" scripts/task.mjs $@ $(ARGS)

.PHONY: docs-dev docs-build docs-preview controls verify-offline benchmark-v2 benchmark-v2-manifest scorecard audit-default ingest-corrections api extension
docs-dev docs-build docs-preview controls verify-offline benchmark-v2 benchmark-v2-manifest scorecard audit-default ingest-corrections api extension:
	"$(NODE)" scripts/task.mjs $@ $(ARGS)
