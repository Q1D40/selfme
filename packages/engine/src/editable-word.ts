import JSZip from "jszip";

const xml = (input: string) =>
  input.replace(
    /[&<>]/g,
    (value) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[value]!,
  );
const wordNS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const relationships =
  "http://schemas.openxmlformats.org/package/2006/relationships";
const office =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";

export type EditableWordParagraph = {
  text: string;
  style?: "Title" | "Heading1" | "DraftHeadline" | "Bullet";
};

export function editableWord(
  paragraphs: EditableWordParagraph[],
  english: boolean,
) {
  const archive = new JSZip();
  const hasBullets = paragraphs.some(
    (paragraph) => paragraph.style === "Bullet",
  );
  const eastAsianFont =
    process.platform === "darwin"
      ? "Songti SC"
      : process.platform === "win32"
        ? "SimSun"
        : "Noto Serif CJK SC";
  // A native Word package with reusable paragraph styles and fully editable text.
  const add = (name: string, content: string) =>
    archive.file(
      name,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${content}`,
      { date: new Date("2000-01-01T00:00:00Z"), createFolders: false },
    );
  add(
    "[Content_Types].xml",
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>${hasBullets ? '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' : ""}</Types>`,
  );
  add(
    "_rels/.rels",
    `<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="${office}officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  add(
    "word/_rels/document.xml.rels",
    `<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="${office}styles" Target="styles.xml"/>${hasBullets ? `<Relationship Id="rId2" Type="${office}numbering" Target="numbering.xml"/>` : ""}</Relationships>`,
  );
  if (hasBullets)
    add(
      "word/numbering.xml",
      `<w:numbering xmlns:w="${wordNS}"><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="360" w:hanging="180"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`,
    );
  add(
    "word/styles.xml",
    `<w:styles xmlns:w="${wordNS}">
    <w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="${eastAsianFont}"/><w:sz w:val="24"/><w:lang w:val="${english ? "en-US" : "zh-CN"}" w:eastAsia="zh-CN"/></w:rPr></w:rPrDefault></w:docDefaults>
    <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:after="120" w:line="264" w:lineRule="auto"/></w:pPr></w:style>
    <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:after="140"/></w:pPr><w:rPr><w:b/><w:sz w:val="38"/></w:rPr></w:style>
    <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="300" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="30"/></w:rPr></w:style>
    <w:style w:type="paragraph" w:styleId="DraftHeadline"><w:name w:val="Draft headline"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/></w:pPr><w:rPr><w:b/></w:rPr></w:style>
  </w:styles>`,
  );
  const lines = paragraphs.map((paragraph) => paragraph.text);
  const content = paragraphs
    .map(({ text, style }) => {
      const properties =
        style === "Bullet"
          ? '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>'
          : style
            ? `<w:pStyle w:val="${style}"/>`
            : "";
      return `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ""}<w:r><w:t xml:space="preserve">${xml(text)}</w:t></w:r></w:p>`;
    })
    .join("");
  add(
    "word/document.xml",
    `<w:document xmlns:w="${wordNS}"><w:body>${content}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`,
  );
  return {
    lines,
    data: archive.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }),
  };
}
