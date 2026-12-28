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
export declare function serializeToXML(obj: any, rootName?: string): string;
/** XML with a DTD or entity declarations: refused (no entity expansion, no external DTD: billion laughs, XXE) */
export declare class XmlDtdError extends Error {
    constructor();
}
/**
 * Parses XML into a plain object
 * A DTD or an entity declaration is refused (XmlDtdError): nothing is ever expanded or fetched. The predefined
 * (&amp; &lt; &gt; &quot; &apos;) and numeric character references are decoded; other references stay as text.
 * @param {string} xml - XML string
 * @returns {any} - Parsed object
 * @throws {XmlDtdError} - On <!DOCTYPE or <!ENTITY
 */
export declare function parseXML(xml: string): any;
