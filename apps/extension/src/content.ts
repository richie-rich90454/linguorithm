import { createPipeline } from "../../../packages/engine/src/index.ts";
import type { AnalysisReport, Diagnostic } from "../../../packages/engine/src/domain.ts";
import panelCss from "./panel.css?inline";
import { createPanel, type Panel } from "./panel.ts";

type Field = HTMLTextAreaElement | HTMLInputElement | HTMLElement;

interface Overlay {
    render(text: string, diagnostics: readonly Diagnostic[]): void;
    position(): void;
    show(): void;
    hide(): void;
    remove(): void;
}

const DEBOUNCE_MS = 600;

function isTextField(node: Element | null): node is Field {
    if (node instanceof HTMLTextAreaElement) return true;
    if (node instanceof HTMLInputElement) return node.type === "text";
    return node instanceof HTMLElement && node.isContentEditable;
}

function readText(field: Field): string {
    return field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement
        ? field.value
        : (field.textContent ?? "");
}

function underlineOverlay(field: HTMLTextAreaElement | HTMLInputElement): Overlay {
    const host = document.createElement("div");
    host.setAttribute("aria-hidden", "true");
    host.dataset.linguorithmOverlay = "";
    Object.assign(host.style, {
        position: "absolute",
        pointerEvents: "none",
        zIndex: "2147483646",
        overflow: "hidden",
        color: "transparent",
        margin: "0",
        border: "0",
        background: "transparent",
    });
    const body = document.createElement("div");
    Object.assign(body.style, { position: "relative", margin: "0", border: "0" });
    host.append(body);
    document.body.append(host);

    function position(): void {
        const style = getComputedStyle(field);
        const rect = field.getBoundingClientRect();
        const left = rect.left + window.scrollX + parseFloat(style.borderLeftWidth || "0");
        const top = rect.top + window.scrollY + parseFloat(style.borderTopWidth || "0");
        Object.assign(host.style, {
            left: `${left}px`,
            top: `${top}px`,
            width: `${field.offsetWidth - parseFloat(style.borderLeftWidth || "0") - parseFloat(style.borderRightWidth || "0")}px`,
            height: `${field.offsetHeight - parseFloat(style.borderTopWidth || "0") - parseFloat(style.borderBottomWidth || "0")}px`,
            padding: style.padding,
            boxSizing: "border-box",
            fontFamily: style.fontFamily,
            fontSize: style.fontSize,
            fontStyle: style.fontStyle,
            fontWeight: style.fontWeight,
            fontVariant: style.fontVariant,
            lineHeight: style.lineHeight,
            letterSpacing: style.letterSpacing,
            textAlign: style.textAlign,
            textIndent: style.textIndent,
            textTransform: style.textTransform,
            whiteSpace: field instanceof HTMLTextAreaElement ? "pre-wrap" : "pre",
            overflowWrap: field instanceof HTMLTextAreaElement ? "break-word" : "normal",
            tabSize: style.tabSize,
        });
        body.style.transform = `translate(${-field.scrollLeft}px, ${-field.scrollTop}px)`;
    }

    function render(text: string, diagnostics: readonly Diagnostic[]): void {
        position();
        const sorted = [...diagnostics]
            .filter((d) => d.end > d.start && d.start < text.length)
            .sort((a, b) => a.start - b.start);
        const parts: (string | HTMLElement)[] = [];
        let cursor = 0;
        for (const diagnostic of sorted) {
            if (diagnostic.start < cursor) continue;
            if (diagnostic.start > cursor) parts.push(text.slice(cursor, diagnostic.start));
            const mark = document.createElement("mark");
            mark.textContent = text.slice(diagnostic.start, diagnostic.end);
            const style =
                diagnostic.certainty === "Possible issue" || diagnostic.category === "Style"
                    ? "#174ae8"
                    : "#c62838";
            mark.style.cssText =
                `background:none;color:transparent;text-decoration:underline;` +
                `text-decoration-thickness:1.5px;text-underline-offset:3px;` +
                `text-decoration-color:${style};`;
            parts.push(mark);
            cursor = diagnostic.end;
        }
        parts.push(`${text.slice(cursor)}\u200b`);
        body.replaceChildren(...parts);
    }

    const onScroll = () => position();
    field.addEventListener("scroll", onScroll, { passive: true });
    const observer = new ResizeObserver(() => position());
    observer.observe(field);

    return {
        render,
        position,
        show() {
            host.style.display = "";
            position();
        },
        hide() {
            host.style.display = "none";
        },
        remove() {
            observer.disconnect();
            field.removeEventListener("scroll", onScroll);
            host.remove();
        },
    };
}

let highlightStyleAdded = false;
function ensureHighlightStyle(): void {
    if (highlightStyleAdded) return;
    highlightStyleAdded = true;
    const style = document.createElement("style");
    style.textContent =
        "::highlight(linguorithm-error){text-decoration:underline;text-decoration-thickness:1.5px;" +
        "text-underline-offset:3px;text-decoration-color:#c62838;background:none;}" +
        "::highlight(linguorithm-note){text-decoration:underline;text-decoration-thickness:1.5px;" +
        "text-underline-offset:3px;text-decoration-color:#174ae8;background:none;}";
    document.head.append(style);
}

function contentEditableHighlights(field: HTMLElement, diagnostics: readonly Diagnostic[]): void {
    const highlights = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
    const Highlight = (window as unknown as { Highlight?: new (...ranges: Range[]) => unknown })
        .Highlight;
    if (!highlights || !Highlight) return;
    ensureHighlightStyle();
    const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT);
    const nodes: { node: Text; start: number }[] = [];
    let total = 0;
    while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        nodes.push({ node, start: total });
        total += node.data.length;
    }
    const locate = (offset: number) => {
        for (const entry of nodes) {
            const length = entry.node.data.length;
            if (offset <= entry.start + length)
                return { node: entry.node, offset: Math.max(0, offset - entry.start) };
        }
        const last = nodes.at(-1);
        return last
            ? { node: last.node, offset: last.node.data.length }
            : { node: field.firstChild as Text, offset: 0 };
    };
    const rangesFor = (predicate: (d: Diagnostic) => boolean) =>
        diagnostics
            .filter((d) => d.end > d.start && predicate(d))
            .map((d) => {
                const from = locate(d.start);
                const to = locate(d.end);
                const range = document.createRange();
                range.setStart(from.node, from.offset);
                range.setEnd(to.node, to.offset);
                return range;
            });
    const isNote = (d: Diagnostic) => d.certainty === "Possible issue" || d.category === "Style";
    highlights.set("linguorithm-error", new Highlight(...rangesFor((d) => !isNote(d))));
    highlights.set("linguorithm-note", new Highlight(...rangesFor(isNote)));
}

function boot(): void {
    const scope = globalThis as unknown as { __linguorithm?: { toggle: () => void } };
    if (scope.__linguorithm) {
        scope.__linguorithm.toggle();
        return;
    }

    const pipeline = createPipeline();
    let panel: Panel | undefined;
    let target: Field | undefined;
    let overlay: Overlay | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let analyzedText = "";
    let report: AnalysisReport | undefined;

    function ensurePanel(): Panel {
        panel ??= createPanel(panelCss, {
            onClose: () => setOpen(false),
            onSelect: selectFinding,
            onApply: applyProposal,
        });
        return panel;
    }

    function setOpen(open: boolean): void {
        const current = ensurePanel();
        if (open) {
            current.show();
            overlay?.show();
        } else {
            current.hide();
            overlay?.hide();
        }
    }

    function attach(field: Field): void {
        if (target === field) return;
        target = field;
        overlay?.remove();
        overlay = undefined;
        if (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement)
            overlay = underlineOverlay(field);
        if (panel?.isVisible()) analyze();
    }

    function analyze(): void {
        const field = target;
        const currentPanel = ensurePanel();
        if (!field) {
            currentPanel.show();
            currentPanel.setMessage("Click into a text field first, then open Linguorithm.");
            return;
        }
        const text = readText(field);
        analyzedText = text;
        currentPanel.position(field.getBoundingClientRect());
        currentPanel.show();
        overlay?.show();
        if (!text.trim()) {
            report = undefined;
            currentPanel.setFindings([], text);
            if (field.isContentEditable) contentEditableHighlights(field, []);
            else overlay?.render(text, []);
            return;
        }
        currentPanel.setBusy(true);
        try {
            report = pipeline.analyze(text);
            currentPanel.setFindings(report.diagnostics, text);
            if (field.isContentEditable) contentEditableHighlights(field, report.diagnostics);
            else overlay?.render(text, report.diagnostics);
        } catch (error) {
            report = undefined;
            currentPanel.setFindings([], text);
            currentPanel.setMessage(
                error instanceof Error ? error.message : "Linguorithm could not read this text.",
            );
        } finally {
            currentPanel.setBusy(false);
        }
    }

    function schedule(): void {
        clearTimeout(timer);
        timer = setTimeout(analyze, DEBOUNCE_MS);
    }

    function selectFinding(diagnostic: Diagnostic): void {
        const field = target;
        if (!field) return;
        field.focus();
        const start = Math.min(diagnostic.start, readText(field).length);
        const end = Math.min(diagnostic.end, readText(field).length);
        if (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) {
            field.setSelectionRange(start, end);
            const style = getComputedStyle(field);
            const lineHeight = parseFloat(style.lineHeight) || 20;
            const lines = field.value.slice(0, start).split("\n").length;
            field.scrollTop = Math.max(0, (lines - 3) * lineHeight);
        } else {
            const selection = window.getSelection();
            const range = document.createRange();
            const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT);
            let offset = 0;
            let startNode: { node: Text; offset: number } | undefined;
            let endNode: { node: Text; offset: number } | undefined;
            while (walker.nextNode()) {
                const node = walker.currentNode as Text;
                const next = offset + node.data.length;
                if (!startNode && start <= next) startNode = { node, offset: start - offset };
                if (!endNode && end <= next) endNode = { node, offset: end - offset };
                offset = next;
            }
            if (startNode && endNode) {
                range.setStart(startNode.node, startNode.offset);
                range.setEnd(endNode.node, endNode.offset);
                selection?.removeAllRanges();
                selection?.addRange(range);
            }
        }
    }

    function writeText(field: Field, text: string): void {
        if (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) {
            const prototype =
                field instanceof HTMLTextAreaElement
                    ? HTMLTextAreaElement.prototype
                    : HTMLInputElement.prototype;
            Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(field, text);
            field.dispatchEvent(
                new InputEvent("input", {
                    bubbles: true,
                    inputType: "insertReplacementText",
                    data: text,
                }),
            );
            return;
        }
        field.focus();
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(field);
        selection?.removeAllRanges();
        selection?.addRange(range);
        if (!document.execCommand("insertText", false, text)) {
            field.textContent = text;
            field.dispatchEvent(new InputEvent("input", { bubbles: true }));
        }
    }

    function applyProposal(diagnostic: Diagnostic, proposalIndex: number): void {
        const field = target;
        const currentPanel = ensurePanel();
        if (!field) return;
        const current = readText(field);
        if (current !== analyzedText) {
            currentPanel.setMessage("Text changed since the check. Review the fresh findings.");
            analyze();
            return;
        }
        const proposal = diagnostic.proposals[proposalIndex];
        if (!proposal) return;
        let next = current;
        for (const edit of [...proposal.edits].sort((a, b) => b.start - a.start)) {
            if (next.slice(edit.start, edit.end) !== edit.expected) {
                currentPanel.setMessage("This suggestion no longer matches the text.");
                analyze();
                return;
            }
            next = next.slice(0, edit.start) + edit.replacement + next.slice(edit.end);
        }
        writeText(field, next);
        analyze();
    }

    function toggle(): void {
        if (panel?.isVisible()) {
            setOpen(false);
            return;
        }
        const active = document.activeElement;
        if (isTextField(active)) attach(active);
        analyze();
    }

    document.addEventListener(
        "focusin",
        (event) => {
            if (isTextField(event.target as Element | null)) attach(event.target as Field);
        },
        true,
    );
    document.addEventListener(
        "input",
        (event) => {
            if (event.target === target) schedule();
        },
        true,
    );
    document.addEventListener(
        "keydown",
        (event) => {
            if (event.key === "Escape" && panel?.isVisible()) setOpen(false);
        },
        true,
    );
    window.addEventListener("resize", () => {
        overlay?.position();
        if (target && panel?.isVisible()) panel.position(target.getBoundingClientRect());
    });
    window.addEventListener(
        "scroll",
        () => {
            overlay?.position();
            if (target && panel?.isVisible()) panel.position(target.getBoundingClientRect());
        },
        { passive: true, capture: true },
    );

    scope.__linguorithm = { toggle };
    toggle();
}

boot();
