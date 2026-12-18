const test = require("node:test");
const assert = require("node:assert/strict");
const data = require("../public/vendor/emoji-data.json");

test("emoji catalog includes every fully qualified Unicode 17 category and unique sequence", () => {
  assert.equal(data.version, "17.0");
  assert.deepEqual(data.categories.map(group => group.name), [
    "Smileys & Emotion", "People & Body", "Animals & Nature", "Food & Drink",
    "Travel & Places", "Activities", "Objects", "Symbols", "Flags"
  ]);
  const items = data.categories.flatMap(group => group.emojis);
  assert.equal(items.length, 3944);
  assert.equal(new Set(items.map(item => item.emoji)).size, items.length);
  assert.ok(items.every(item => item.name && item.keywords && item.emoji && !item.emoji.includes("\uFFFD")));
  for (const name of ["grinning face", "thumbs up: medium skin tone", "flag: India", "red heart"]) {
    assert.ok(items.some(item => item.name === name), `Missing ${name}`);
  }
});
