const fs = require("node:fs");
const path = require("node:path");

const input = process.argv[2];
if (!input) throw new Error("Usage: node scripts\\build-emoji-data.js <emoji-test.txt>");
const source = fs.readFileSync(input, "utf8");
if (!source.includes("# Version: 17.0")) throw new Error("Expected Unicode Emoji 17.0 data.");
const categories = [];
let category;
let subgroup;
for (const line of source.split(/\r?\n/)) {
  if (line.startsWith("# group: ")) {
    category = { name: line.slice(9), emojis: [] };
    categories.push(category);
  } else if (line.startsWith("# subgroup: ")) {
    subgroup = line.slice(12).replace(/-/g, " ");
  } else {
    const match = line.match(/^([0-9A-F ]+)\s*;\s*fully-qualified\s*#\s*\S+\s+E[\d.]+\s+(.+)$/);
    if (!match) continue;
    if (!category) throw new Error("Emoji has no category.");
    category.emojis.push({
      emoji: String.fromCodePoint(...match[1].trim().split(/\s+/).map(code => parseInt(code, 16))),
      name: match[2],
      keywords: subgroup
    });
  }
}
const data = {
  version: "17.0",
  source: "https://unicode.org/Public/17.0.0/emoji/emoji-test.txt",
  license: "https://www.unicode.org/license.txt",
  categories: categories.filter(group => group.emojis.length)
};
if (data.categories.length !== 9 || data.categories.flatMap(group => group.emojis).length < 3900) {
  throw new Error("Incomplete Unicode emoji dataset.");
}
fs.writeFileSync(path.join(__dirname, "..", "public", "vendor", "emoji-data.json"), JSON.stringify(data));
console.log(`Built ${data.categories.length} categories and ${data.categories.flatMap(group => group.emojis).length} emojis.`);
