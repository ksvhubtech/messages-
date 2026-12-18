const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

test("login uses inline errors for empty or invalid fields without sending requests", async () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "app.html"), "utf8");
  for (const id of ["phone-start-form", "phone-verify-form"]) assert.ok(html.includes(`id="${id}" novalidate`));
  const field = () => ({ value: "", required: false, removeAttribute() {} });
  let start, verify, error, requests = 0, step;
  const context = vm.createContext({
    phoneNumberInput: field(), phoneNameInput: field(), phoneCodeInput: field(), phoneCodeConfirmInput: field(),
    phoneStartForm: { addEventListener(event, handler) { start = handler; } },
    phoneVerifyForm: { addEventListener(event, handler) { verify = handler; } },
    document: { querySelector: () => ({ disabled: false }) },
    setLoginError(message) { error = message; },
    showLoginFieldError(input, message) { error = message; },
    showPasscodeStep(check) { step = check; },
    api: async (url, options) => { requests++; return JSON.parse(options.body); },
    configureLogin: async () => {}, pendingPhoneNumber: "+919876543210", passcodeMode: "setup"
  });
  const from = source.indexOf('phoneStartForm.addEventListener("submit"');
  vm.runInContext(source.slice(from, source.indexOf('\ndocument.querySelector("#change-phone-number")', from)), context);
  for (const value of ["", "abc", "+123", "000000000000"]) {
    context.phoneNumberInput.value = value;
    await start({ preventDefault() {} });
    assert.match(error, /mobile number/);
    assert.equal(requests, 0);
  }
  context.phoneNumberInput.value = "98765 43210";
  await start({ preventDefault() {} });
  assert.equal(step.phoneNumber, "+919876543210");
  const baseline = requests;
  context.phoneNameInput.required = true;
  await verify({ preventDefault() {} });
  assert.match(error, /name/);
  context.phoneNameInput.value = "Alex";
  await verify({ preventDefault() {} });
  assert.match(error, /exactly 4 digits/);
  context.phoneCodeInput.value = "1234";
  await verify({ preventDefault() {} });
  assert.match(error, /Re-enter/);
  context.phoneCodeConfirmInput.value = "4321";
  await verify({ preventDefault() {} });
  assert.match(error, /don't match/);
  assert.equal(requests, baseline);
  context.phoneCodeConfirmInput.value = "1234";
  await verify({ preventDefault() {} });
  assert.equal(requests, baseline + 1);
});
