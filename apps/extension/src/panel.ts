import type { CorrectionProposal, Diagnostic } from "../../../packages/engine/src/domain.ts";

export interface PanelCallbacks {
    onClose: () => void;
    onSelect: (diagnostic: Diagnostic) => void;
    onApply: (diagnostic: Diagnostic, proposalIndex: number) => void;
}

export interface Panel {
    readonly host: HTMLElement;
    setBusy(busy: boolean): void;
    setMessage(message: string): void;
    setFindings(findings: readonly Diagnostic[], text: string): void;
    show(): void;
    hide(): void;
    isVisible(): boolean;
    position(rect: DOMRect): void;
}

function element<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className) node.className = className;
    return node;
}

/** The corrected excerpt for one proposal, or undefined when edits no longer match. */
function corrected(
    text: string,
    diagnostic: Diagnostic,
    proposal: CorrectionProposal,
): { before: string; after: string } | undefined {
    let start = diagnostic.start;
    let end = diagnostic.end;
    for (const edit of proposal.edits) {
        start = Math.min(start, edit.start);
        end = Math.max(end, edit.end);
    }
    if (start < 0 || end > text.length || start >= end) return undefined;
    const before = text.slice(start, end);
    let after = before;
    for (const edit of [...proposal.edits].sort((a, b) => b.start - a.start)) {
        const from = edit.start - start;
        const to = edit.end - start;
        if (from < 0 || to > after.length || after.slice(from, to) !== edit.expected)
            return undefined;
        after = after.slice(0, from) + edit.replacement + after.slice(to);
    }
    return { before, after };
}

export function createPanel(css: string, callbacks: PanelCallbacks): Panel {
    const host = element("div");
    host.setAttribute("data-linguorithm", "");
    host.style.cssText =
        "position:fixed;inset:0;pointer-events:none;z-index:2147483647;contain:layout style;";
    const shadow = host.attachShadow({ mode: "open" });
    const style = element("style");
    style.textContent = css;

    const panel = element("section", "panel");
    panel.setAttribute("aria-label", "Linguorithm findings");
    panel.hidden = true;

    const header = element("header");
    const brand = element("span", "brand");
    brand.textContent = "Linguorithm";
    const count = element("span", "count");
    const close = element("button", "close");
    close.type = "button";
    close.setAttribute("aria-label", "Close findings");
    close.textContent = "×";
    close.addEventListener("click", () => callbacks.onClose());
    header.append(brand, count, close);

    const status = element("p", "status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    status.setAttribute("aria-atomic", "true");

    const list = element("div", "findings");

    panel.append(header, status, list);
    shadow.append(style, panel);
    document.documentElement.append(host);

    let lastRect: DOMRect | undefined;

    function renderFinding(diagnostic: Diagnostic, index: number, text: string): HTMLElement {
        const article = element("article", "finding");

        const select = element("button", "finding-select");
        select.type = "button";
        select.setAttribute(
            "aria-label",
            `${diagnostic.title}. ${diagnostic.category}, ${diagnostic.certainty}. Show in text.`,
        );
        const meta = element("span", "meta");
        meta.textContent = `${diagnostic.category} · ${diagnostic.certainty}`;
        const title = element("strong");
        title.textContent = diagnostic.title;
        select.append(meta, title);
        select.addEventListener("click", () => callbacks.onSelect(diagnostic));

        const detail = element("div", "detail");
        const explanation = element("p", "explanation");
        explanation.textContent = diagnostic.explanation;
        detail.append(explanation);

        diagnostic.proposals.forEach((proposal, proposalIndex) => {
            const row = element("div", "proposal");
            const body = element("div", "proposal-text");
            const label = element("span", "proposal-label");
            label.textContent = proposal.label;
            body.append(label);
            const change = corrected(text, diagnostic, proposal);
            if (change) {
                const line = element("p", "proposal-change");
                const before = element("del");
                before.textContent = change.before || "∅";
                const after = element("ins");
                after.textContent = change.after || "∅";
                line.append(before, document.createTextNode(" → "), after);
                body.append(line);
            }
            const apply = element("button", "apply");
            apply.type = "button";
            apply.textContent = "Apply";
            apply.setAttribute("aria-label", `Apply suggestion: ${proposal.label}`);
            apply.addEventListener("click", () => callbacks.onApply(diagnostic, proposalIndex));
            row.append(body, apply);
            detail.append(row);
        });

        article.append(select, detail);
        article.id = `linguorithm-finding-${index}`;
        return article;
    }

    function position(rect: DOMRect): void {
        lastRect = rect;
        const margin = 8;
        const width = panel.offsetWidth || 360;
        const height = panel.offsetHeight || 240;
        const left = Math.min(
            Math.max(rect.left, margin),
            Math.max(margin, window.innerWidth - width - margin),
        );
        const top =
            rect.bottom + margin + height <= window.innerHeight
                ? rect.bottom + margin
                : Math.max(
                      margin,
                      Math.min(rect.top - margin - height, window.innerHeight - height - margin),
                  );
        panel.style.left = `${left}px`;
        panel.style.top = `${top}px`;
        panel.style.right = "auto";
        panel.style.bottom = "auto";
    }

    return {
        host,
        setBusy(busy) {
            panel.setAttribute("aria-busy", String(busy));
            if (busy) status.textContent = "Checking your writing…";
        },
        setMessage(message) {
            status.textContent = message;
        },
        setFindings(findings, text) {
            count.textContent = findings.length === 1 ? "1 finding" : `${findings.length} findings`;
            status.textContent = findings.length
                ? "Review each suggestion. Your text changes only when you choose Apply."
                : "No supported issues found. Read through once more for meaning and flow.";
            list.replaceChildren();
            if (!findings.length) {
                const empty = element("p", "empty");
                empty.textContent =
                    "An unmarked passage is not a guarantee of correctness. The engine checks documented constructions only.";
                list.append(empty);
            } else {
                findings.forEach((finding, index) =>
                    list.append(renderFinding(finding, index, text)),
                );
            }
            if (lastRect) position(lastRect);
        },
        show() {
            panel.hidden = false;
            if (lastRect) position(lastRect);
        },
        hide() {
            panel.hidden = true;
        },
        isVisible() {
            return !panel.hidden;
        },
        position,
    };
}
