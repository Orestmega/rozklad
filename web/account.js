// Вхід, реєстрація і зміна пароля.
import { S, sb, ui, esc, icon, seg, fold, foldButton, toast } from "./core.js";
import { openSheet, updateSheet, closeSheet } from "./sheet.js";
import { LOGO } from "./splash.js";

const L = S.login;

/** Чи відкрита реєстрація, вирішує база: там і межа кількості входів. */
export const askSignup = () => sb.rpc("can_register").then(({ data }) => { L.open = data === true; }, () => {});

const SAY = {
  invalid_credentials: "Неправильна пошта або пароль.",
  user_already_exists: "На цю пошту вхід уже є. Увійди зі своїм паролем.",
  email_address_invalid: "Перевір, чи правильно написано пошту.",
  weak_password: "Пароль заслабкий, візьми довший.",
  same_password: "Це і є твій теперішній пароль: можеш входити з ним.",
  over_request_rate_limit: "Забагато спроб. Зачекай кілька хвилин.",
  signup_disabled: "Реєстрацію зараз закрито.",
  reauthentication_needed: "Для зміни пароля сервер просить увійти ще раз.",
};
const explain = (e) => SAY[e.code] ?? (!e.status || /fetch|network|load failed/i.test(e.message) ? "Немає звʼязку. Спробуй ще раз." : "Не вийшло. Спробуй ще раз.");

/** Поле пароля з «оком»: на телефоні легко схибити, не бачачи, що набираєш. */
const secret = (fresh, hint) => `<div class="secret"><input class="field" type="${L.peek ? "text" : "password"}" name="password" autocomplete="${fresh ? "new-password" : "current-password"}" autocapitalize="none" autocorrect="off" spellcheck="false" minlength="8" placeholder="${hint}" aria-label="${hint}" required>
  <button type="button" data-action="peek" aria-pressed="${L.peek}" aria-label="Показати пароль">${icon(L.peek ? "eyeOff" : "eye")}</button></div>`;
const button = (text) => `<button class="btn${L.busy ? " busy" : ""}"${L.busy ? " disabled" : ""}>${L.busy ? icon("refresh") : text}</button>`;
const problem = () => (L.error ? `<p class="err" role="alert">${icon("alert")}${esc(L.error)}</p>` : "");

export function renderLogin() {
  const signup = L.mode === "signup";
  return `<section class="login">${LOGO}
    <h1>${signup ? "Створи вхід" : "З поверненням"}</h1>
    <p>${signup ? "Дім, маршрути й вибір пар у кожного свої, тому новий вхід спершу порожній." : "Пошта й пароль ті самі, що й на інших твоїх пристроях."}</p>
    ${L.open ? seg("login-mode", [["signin", "Вхід"], ["signup", "Реєстрація"]], L.mode) : ""}
    <form data-form="${L.mode}">
      <input class="field" type="email" name="email" autocomplete="username" inputmode="email" placeholder="Пошта" aria-label="Пошта" value="${esc(L.email)}" required>
      ${secret(signup, signup ? "Новий пароль, від 8 символів" : "Пароль")}
      ${button(signup ? "Створити й увійти" : "Увійти")}
    </form>
    ${problem()}
    ${signup ? "" : `${foldButton("forgot", "Не памʼятаю пароль")}
    ${fold("forgot", `<p class="note">Відкрий «Розклад» на пристрої, де вхід уже є, наприклад на компʼютері. Там: Налаштування → Змінити пароль. Потім увійди тут із новим.</p>`)}`}</section>`;
}

const passwordSheet = () => `<h2>Новий пароль</h2>
  <p class="note">З ним і поштою ${esc(S.session?.user?.email)} увійдеш на телефоні чи іншому пристрої.</p>
  <form data-form="password">
    <input type="email" name="email" autocomplete="username" value="${esc(S.session?.user?.email)}" hidden>
    ${secret(true, "Від 8 символів")}
    ${button("Зберегти")}
  </form>${problem()}`;

const redraw = () => { ui.render(); updateSheet(); };

export const accountActions = {
  peek: () => { L.peek = !L.peek; redraw(); },
  "login-mode": (t) => { L.mode = t.dataset.v; L.error = ""; ui.render(); },
  "pass-open": () => { Object.assign(L, { error: "", peek: false }); openSheet(passwordSheet); },
};

/** Усі три форми: увійти, створити вхід, змінити пароль. */
export async function submitAccount(form) {
  const kind = form.dataset.form, email = form.email.value.trim(), password = form.password.value;
  if (kind !== "password") L.email = email;
  Object.assign(L, { busy: true, error: "" });
  redraw();
  const { data, error } = await (kind === "password" ? sb.auth.updateUser({ password }) : kind === "signup" ? sb.auth.signUp({ email, password }) : sb.auth.signInWithPassword({ email, password }));
  L.busy = false;
  if (error) {
    L.error = kind === "signup" && error.code === "unexpected_failure" ? SAY.signup_disabled : explain(error);     // так відповідає межа в базі
    if (error.code === "user_already_exists") L.mode = "signin";
  } else if (kind === "password") {
    closeSheet();
    toast("Пароль змінено", true);
  } else if (!data.session) L.error = "Підтверди пошту за посиланням у листі, а тоді увійди.";
  redraw();
}
