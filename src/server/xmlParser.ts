/**
 * Built-in lightweight XML parser and serializer for LyraJS
 * Converts XML strings to JavaScript objects and vice versa
 */

/**
 * Serialize JavaScript object to XML string
 * @param {any} obj - Object to serialize
 * @param {string} [rootName='root'] - Root element name
 * @returns {string} - XML string
 */
export function serializeToXML(obj: any, rootName: string = 'root'): string {
    /**
     * Convert a value to XML element
     * @param {string} key - Element name
     * @param {any} value - Element value
     * @param {number} indent - Indentation level
     * @returns {string} - XML element string
     */
    function valueToXML(key: string, value: any, indent: number = 0): string {
        const spaces = '  '.repeat(indent);

        if (value === null || value === undefined) {
            return `${spaces}<${key} />`;
        }

        if (typeof value === 'object' && !Array.isArray(value)) {
            // Separate attributes from child elements
            const attributes: string[] = [];
            const children: string[] = [];

            for (const [k, v] of Object.entries(value)) {
                if (k.startsWith('@')) {
                    // Attribute
                    const attrName = k.substring(1);
                    attributes.push(`${attrName}="${escapeXML(String(v))}"`);
                } else if (k === '_text') {
                    // Text content
                    children.push(escapeXML(String(v)));
                } else {
                    // Child element
                    children.push(valueToXML(k, v, indent + 1));
                }
            }

            const attrString = attributes.length > 0 ? ' ' + attributes.join(' ') : '';

            if (children.length === 0) {
                return `${spaces}<${key}${attrString} />`;
            }

            const hasOnlyText = children.length === 1 && !children[0].includes('<');
            if (hasOnlyText) {
                return `${spaces}<${key}${attrString}>${children[0]}</${key}>`;
            }

            return `${spaces}<${key}${attrString}>\n${children.join('\n')}\n${spaces}</${key}>`;
        }

        if (Array.isArray(value)) {
            // Handle arrays by repeating the element
            return value.map(item => valueToXML(key, item, indent)).join('\n');
        }

        // Primitive value
        return `${spaces}<${key}>${escapeXML(String(value))}</${key}>`;
    }

    /**
     * Escape special XML characters
     * @param {string} str - String to escape
     * @returns {string} - Escaped string
     */
    function escapeXML(str: string): string {
        return str
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&apos;');
    }

    // Handle root element
    if (typeof obj === 'object' && !Array.isArray(obj)) {
        const keys = Object.keys(obj);
        if (keys.length === 1 && !keys[0].startsWith('@')) {
            // Object has single key, use it as root
            const key = keys[0];
            return `<?xml version="1.0" encoding="UTF-8"?>\n${valueToXML(key, obj[key], 0)}`;
        }
    }

    return `<?xml version="1.0" encoding="UTF-8"?>\n${valueToXML(rootName, obj, 0)}`;
}

/**
 * Parse XML string to JavaScript object
 * @param {string} xml - XML string to parse
 * @returns {any} - Parsed object
 */
/** An opening tag: name (no "/"), attributes, and "/" when self-closing */
const OPENING_TAG = /^<([^\s>\/]+)(\s[^>]*?)?\s*(\/)?>/;

function parseXMLTree(xml: string): any {
    // Remove XML declaration and comments
    xml = xml.replace(/<\?xml.*?\?>/g, '').replace(/<!--.*?-->/gs, '').trim();

    /**
     * Parse a single XML node
     * @param {string} xmlString - XML string
     * @returns {any} - Parsed node
     */
    function parseNode(xmlString: string): any {
        xmlString = xmlString.trim();

        // Match opening tag with attributes (a self-closing tag's "/" is not part of its name)
        const tagMatch = xmlString.match(OPENING_TAG)
        if (!tagMatch) return xmlString;

        const tagName = tagMatch[1];
        const attributesString = tagMatch[2] || '';

        // Check if it's a self-closing tag
        if (tagMatch[3] === '/') {
            const attributes = parseAttributes(attributesString);
            return { [tagName]: { ...attributes } };
        }

        // Find matching closing tag
        // Searched after the opening tag: counted from the start, the element's own tag made every element "unclosed"
        // (returned as text: XML bodies were never parsed)
        const afterOpening = tagMatch[0].length;
        const relativeClosing = findClosingTag(xmlString.substring(afterOpening), tagName);
        const closingIndex = relativeClosing === -1 ? -1 : afterOpening + relativeClosing;

        if (closingIndex === -1) {
            // No closing tag found, treat as text
            return xmlString;
        }

        // Extract content between opening and closing tags
        const contentStart = tagMatch[0].length;
        const content = xmlString.substring(contentStart, closingIndex).trim();

        // Parse attributes
        const attributes = parseAttributes(attributesString);

        // Check if content contains child elements or is just text
        if (!content.includes('<')) {
            // Plain text content
            const result: any = {};
            if (Object.keys(attributes).length > 0) {
                result[tagName] = {
                    _text: content,
                    ...attributes
                };
            } else {
                result[tagName] = content;
            }
            return result;
        }

        // Parse child elements
        const children = parseChildren(content);

        const result: any = {};
        if (Object.keys(attributes).length > 0) {
            result[tagName] = {
                ...attributes,
                ...children
            };
        } else {
            result[tagName] = children;
        }

        return result;
    }

    /**
     * Find the index of the matching closing tag
     * @param {string} xml - XML string
     * @param {string} tagName - Tag name to find closing tag for
     * @returns {number} - Index of closing tag or -1 if not found
     */
    function findClosingTag(xml: string, tagName: string): number {
        const openTag = new RegExp(`<${tagName}[\\s>]`, 'g');
        const closeTag = new RegExp(`</${tagName}>`, 'g');

        let depth = 0;
        let position = 0;

        while (position < xml.length) {
            openTag.lastIndex = position;
            closeTag.lastIndex = position;

            const openMatch = openTag.exec(xml);
            const closeMatch = closeTag.exec(xml);

            if (!closeMatch) return -1;

            if (openMatch && openMatch.index < closeMatch.index) {
                depth++;
                position = openMatch.index + openMatch[0].length;
            } else {
                if (depth === 0) {
                    return closeMatch.index;
                }
                depth--;
                position = closeMatch.index + closeMatch[0].length;
            }
        }

        return -1;
    }

    /**
     * Parse attributes from attribute string
     * @param {string} attrString - Attributes string
     * @returns {any} - Object with attributes
     */
    function parseAttributes(attrString: string): any {
        const attributes: any = {};
        const attrRegex = /(\w+)=["']([^"']*)["']/g;
        let match;

        while ((match = attrRegex.exec(attrString)) !== null) {
            attributes[`@${match[1]}`] = match[2];
        }

        return attributes;
    }

    /**
     * Parse child elements
     * @param {string} content - Content string
     * @returns {any} - Parsed children
     */
    function parseChildren(content: string): any {
        const children: any = {};
        let rest = content.trim();

        while (rest.startsWith('<')) {
            const opening = rest.match(OPENING_TAG);
            if (!opening) break;
            const tagName = opening[1];

            // The whole child element: its self-closing tag, or up to its matching closing tag (nesting counted)
            let element: string;
            if (opening[3] === '/') {
                element = opening[0];
            } else {
                const relativeClosing = findClosingTag(rest.substring(opening[0].length), tagName);
                if (relativeClosing === -1) break;
                element = rest.substring(0, opening[0].length + relativeClosing + `</${tagName}>`.length);
            }
            const parsed = parseNode(element);

            // Merge into children
            const key = Object.keys(parsed)[0];
            if (key in children) {
                // Multiple elements with same tag name - convert to array
                if (!Array.isArray(children[key])) {
                    children[key] = [children[key]];
                }
                children[key].push(parsed[key]);
            } else {
                children[key] = parsed[key];
            }

            rest = rest.substring(element.length).trim();
        }

        return children;
    }

    // Start parsing from root
    return parseNode(xml);
}


/** XML with a DTD or entity declarations: refused (no entity expansion, no external DTD: billion laughs, XXE) */
export class XmlDtdError extends Error {
    constructor() {
        super('XML DTDs and entity declarations are not accepted');
        this.name = 'XmlDtdError';
    }
}

const PREDEFINED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Decodes the predefined and numeric character references; any other entity reference stays as written */
const decodeEntities = (text: string): string =>
    text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (whole, ref: string) => {
        if (ref[0] !== '#') return PREDEFINED_ENTITIES[ref];
        const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    });

const decodeTree = (value: any): any => {
    if (typeof value === 'string') return decodeEntities(value);
    if (Array.isArray(value)) return value.map(decodeTree);
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, decodeTree(v)]));
    }
    return value;
};

/**
 * Parses XML into a plain object
 * A DTD or an entity declaration is refused (XmlDtdError): nothing is ever expanded or fetched. The predefined
 * (&amp; &lt; &gt; &quot; &apos;) and numeric character references are decoded; other references stay as text.
 * @param {string} xml - XML string
 * @returns {any} - Parsed object
 * @throws {XmlDtdError} - On <!DOCTYPE or <!ENTITY
 */
export function parseXML(xml: string): any {
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new XmlDtdError();
    return decodeTree(parseXMLTree(xml));
}
