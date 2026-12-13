/**
 * DOMDiff - A lightweight DOM diffing utility to patch the DOM instead of replacing it.
 * Designed for high-performance Vanilla JS applications where state changes should
 * not cause global UI flickering.
 * 
 * @author Antigravity (Senior Amazon Engineer)
 */
import { isSafeHtml, toSafeHtmlString } from './SafeHtml.js';

// REQ-R1A-06: validacion WebIDL de Node resistente a objetos falsificados y cross-realm.
export function isDomNode(node, { allowComment = false } = {}) {
    if (!node || typeof node !== 'object') return false;
    if (typeof Node === 'undefined' || typeof Node.prototype?.hasChildNodes !== 'function') {
        return false;
    }
    try {
        Node.prototype.hasChildNodes.call(node);
    } catch (_) {
        return false;
    }
    const t = node.nodeType;
    if (t === 1 || t === 3 || t === 11) return true;
    return allowComment && t === 8;
}

export class DOMDiff {
    /**
     * Patches an existing DOM element to match a new HTML structure.
     * @param {HTMLElement} target - The current DOM element to update.
     * @param {string|HTMLElement|object} source - The new HTML string, SafeHtml, or element to compare against.
     */
    static apply(target, source) {
        if (!isDomNode(target)) return;

        if (typeof source === 'string' || isSafeHtml(source)) {
            const template = document.createElement('template');
            template.innerHTML = toSafeHtmlString(source).trim();
            
            // We patch the children of 'target' to match the children of the template
            this.patchChildren(target, template.content);
            return;
        }

        if (!isDomNode(source, { allowComment: true })) return;
        this.patch(target, source);
    }

    /**
     * Patches an element to match a new element AT THE SAME LEVEL (the target
     * IS the element being updated, not a container of it).
     *
     * Use this when the source HTML's root corresponds to `target` itself
     * (e.g. updating a single `<div id="emp-row-x">` row). Unlike apply()
     * with a string — which patches the target's CHILDREN against the
     * template (container semantics, used by RenderManager) — this patches
     * the target node itself: its attributes/class and its children.
     *
     * Without this, updating a row via apply() nested the new row inside the
     * old one and dropped sibling columns, collapsing the card's flex layout.
     *
     * @param {HTMLElement} target - The element to update in place.
     * @param {string|HTMLElement|object} source - New HTML/SafeHtml/Node whose root maps to target.
     */
    static patchSelf(target, source) {
        if (!isDomNode(target)) return;

        let newRoot = source;
        if (typeof source === 'string' || isSafeHtml(source)) {
            const template = document.createElement('template');
            template.innerHTML = toSafeHtmlString(source).trim();
            newRoot = template.content.firstElementChild;
        } else if (!isDomNode(source, { allowComment: true })) {
            return;
        }
        if (!newRoot) return;

        this.patch(target, newRoot);
    }

    /**
     * Recursively patches oldNode to match newNode.
     * @param {Node} oldNode 
     * @param {Node} newNode 
     */
    static patch(oldNode, newNode) {
        // 1. If nodes are different types, replace entirely
        if (oldNode.nodeType !== newNode.nodeType || oldNode.nodeName !== newNode.nodeName) {
            if (oldNode.parentNode) {
                oldNode.parentNode.replaceChild(newNode.cloneNode(true), oldNode);
            }
            return;
        }

        // 2. Handle Text Nodes
        if (oldNode.nodeType === 3) {
            if (oldNode.textContent !== newNode.textContent) {
                oldNode.textContent = newNode.textContent;
            }
            return;
        }

        // 3. Handle Element Nodes
        if (oldNode.nodeType === 1) {
            this.patchAttributes(oldNode, newNode);
            this.patchChildren(oldNode, newNode);
        }
    }

    /**
     * Syncs attributes from newNode to oldNode.
     * @param {HTMLElement} oldNode 
     * @param {HTMLElement} newNode 
     */
    static patchAttributes(oldNode, newNode) {
        const oldAttrs = oldNode.attributes;
        const newAttrs = newNode.attributes;

        // Add or update attributes from newNode
        for (let i = 0; i < newAttrs.length; i++) {
            const { name, value } = newAttrs[i];
            if (oldNode.getAttribute(name) !== value) {
                oldNode.setAttribute(name, value);
            }
        }

        // Remove attributes that are not in newNode
        for (let i = oldAttrs.length - 1; i >= 0; i--) {
            const { name } = oldAttrs[i];
            if (!newNode.hasAttribute(name)) {
                oldNode.removeAttribute(name);
            }
        }

        // Controlled checkboxes may have a dirty property after a click.
        if (newNode.tagName === 'INPUT' && newNode.hasAttribute('data-controlled-checked') && oldNode.checked !== newNode.checked) {
            oldNode.checked = newNode.checked;
        }

        // Special handling for value property in inputs/textarea
        if (oldNode.tagName === 'INPUT' || oldNode.tagName === 'TEXTAREA') {
            if (oldNode.value !== newNode.value) {
                oldNode.value = newNode.value;
            }
        }
    }

    /**
     * Syncs children of oldNode to match children of newNode.
     * @param {HTMLElement} oldNode 
     * @param {HTMLElement} newNode 
     */
    static patchChildren(oldNode, newNode) {
        const oldChildren = Array.from(oldNode.childNodes);
        const newChildren = Array.from(newNode.childNodes);

        const maxLength = Math.max(oldChildren.length, newChildren.length);

        for (let i = 0; i < maxLength; i++) {
            const oldChild = oldChildren[i];
            const newChild = newChildren[i];

            // Case 1: New child exists, but no old child -> Append
            if (!oldChild && newChild) {
                oldNode.appendChild(newChild.cloneNode(true));
                continue;
            }

            // Case 2: Old child exists, but no new child -> Remove
            if (oldChild && !newChild) {
                oldNode.removeChild(oldChild);
                continue;
            }

            // Case 3: Both exist -> Patch recursively
            if (oldChild && newChild) {
                // ⚡ Mega-Opt: Si tienen un "fingerprint" de memoización, comparar primero.
                // Esto es mucho más rápido que isEqualNode para componentes complejos.
                if (oldChild.nodeType === 1 && newChild.nodeType === 1) {
                    const oldFingerprint = oldChild.getAttribute('data-memo-f');
                    const newFingerprint = newChild.getAttribute('data-memo-f');
                    if (oldFingerprint && newFingerprint && oldFingerprint === newFingerprint) {
                        continue;
                    }
                }

                // ⚡ Optimización Alpha: Si el nodo es idéntico estructuralmente, saltar el parcheo.
                if (oldChild.isEqualNode(newChild)) continue;
                
                this.patch(oldChild, newChild);
            }
        }
    }
}

