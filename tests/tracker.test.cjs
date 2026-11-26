const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const inline = /<script>([\s\S]*?)<\/script>/.exec(html);
const script = new vm.Script(inline[1], {
  filename: 'index.html',
  lineOffset: html.slice(0, inline.index).split('\n').length - 1,
});
const clockTime = new Date(2026, 10, 26, 12).getTime();
const today = '2026-11-26';
const previousDay = '2026-11-25';
const settle = () => new Promise(resolve => setImmediate(resolve));

class Element {
  constructor() {
    this.children = [];
    this.events = new Map();
    this.attributes = new Map();
    this.style = {};
    this.value = '';
    this.className = '';
    this.classList = {
      contains: name => this.className.split(/\s+/).includes(name),
      toggle: (name, force) => {
        const classes = new Set(this.className.split(/\s+/).filter(Boolean));
        if (force) classes.add(name);
        else classes.delete(name);
        this.className = [...classes].join(' ');
      },
    };
  }

  get textContent() { return this.text; }
  set textContent(value) {
    this.text = String(value);
    this.children = [];
  }

  setAttribute(name, value) { this.attributes.set(name, value); }
  getAttribute(name) { return this.attributes.get(name); }
  removeAttribute(name) { this.attributes.delete(name); }
  appendChild(element) { this.children.push(element); }
  addEventListener(name, callback) { this.events.set(name, callback); }
  focus() {}

  dispatch(name) {
    this.events.get(name)?.call(this, { preventDefault() {} });
  }

  click() {
    if (!this.disabled) this.dispatch('click');
  }

  getContext() {
    return { setTransform() {}, clearRect() {}, fillRect() {}, strokeRect() {} };
  }
}

function snapshot(uid, data) {
  return { id: uid, exists: data !== undefined, data: () => structuredClone(data) };
}

function mergeFields(current, patch) {
  for (const [key, value] of Object.entries(patch)) {
    const isNonEmptyMap =
      value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length;
    current[key] = isNonEmptyMap
      ? mergeFields(current[key] || {}, value)
      : structuredClone(value);
  }
  return current;
}

function memoryFirestore(initialDocs) {
  const docs = new Map(Object.entries(structuredClone(initialDocs)));
  const versions = new Map();
  const listeners = new Set();
  const writes = [];
  let nextCommitGate;
  let nextCommitError;
  let retries = 0;

  function notify(listener, fromCache = false) {
    const contents = JSON.stringify([...docs]);
    if (contents === listener.lastContents && !listener.includeMetadataChanges) return;
    listener.lastContents = contents;
    const metadata = { fromCache, hasPendingWrites: false };
    if (listener.uid) {
      listener.next({ ...snapshot(listener.uid, docs.get(listener.uid)), metadata });
      return;
    }
    listener.next({
      metadata,
      forEach: visit => docs.forEach((data, uid) => visit(snapshot(uid, data))),
    });
  }

  function subscribe(ownListeners, uid, options, callback, onError) {
    const listener = {
      uid,
      next: typeof options === 'function' ? options : callback,
      error: typeof options === 'function' ? callback : onError,
      includeMetadataChanges: options?.includeMetadataChanges,
    };
    listeners.add(listener);
    ownListeners.add(listener);
    return () => {
      listeners.delete(listener);
      ownListeners.delete(listener);
    };
  }

  function commit(uid, patch, options) {
    docs.set(uid, options?.merge
      ? mergeFields(docs.get(uid) || {}, patch)
      : structuredClone(patch));
    versions.set(uid, (versions.get(uid) || 0) + 1);
    writes.push(uid);
    for (const listener of listeners) notify(listener);
  }

  return {
    writes,
    retries: () => retries,
    day: (uid, day = today) => structuredClone(docs.get(uid)?.days?.[day]),
    failNextCommit() {
      nextCommitError = Object.assign(new Error('Connection unavailable'), { code: 'unavailable' });
    },
    pauseNextCommit() {
      let release;
      let reach;
      const reached = new Promise(resolve => { reach = resolve; });
      const released = new Promise(resolve => { release = resolve; });
      nextCommitGate = { reach, released };
      return { reached, release };
    },
    connect() {
      const ownListeners = new Set();
      return {
        emitSnapshot: fromCache => ownListeners.forEach(listener => notify(listener, fromCache)),
        rejectSnapshot(code) {
          const error = Object.assign(new Error(code), { code });
          for (const listener of ownListeners) {
            listeners.delete(listener);
            ownListeners.delete(listener);
            listener.error?.(error);
          }
        },
        disconnect() {
          for (const listener of ownListeners) listeners.delete(listener);
          ownListeners.clear();
        },
        collection: name => {
          assert.equal(name, 'logs');
          return {
            onSnapshot: (...args) => subscribe(ownListeners, null, ...args),
            doc: uid => ({
              uid,
              onSnapshot: (...args) => subscribe(ownListeners, uid, ...args),
              async set(patch, options) {
                await Promise.resolve();
                commit(uid, patch, options);
              },
            }),
          };
        },
        async runTransaction(apply) {
          const gate = nextCommitGate;
          const error = nextCommitError;
          nextCommitGate = undefined;
          nextCommitError = undefined;
          for (let attempt = 0; attempt < 5; attempt++) {
            const reads = new Map();
            const pending = [];
            const result = await apply({
              async get({ uid }) {
                reads.set(uid, versions.get(uid) || 0);
                const value = structuredClone(docs.get(uid));
                return snapshot(uid, value);
              },
              set({ uid }, patch, options) { pending.push([uid, patch, options]); },
            });
            if (gate && attempt === 0) {
              gate.reach();
              await gate.released;
            }
            if (error) throw error;
            if ([...reads].some(([uid, version]) => (versions.get(uid) || 0) !== version)) {
              retries++;
              continue;
            }
            for (const change of pending) commit(...change);
            return result;
          }
          throw new Error('Too many transaction retries');
        },
      };
    },
  };
}

function memoryOutbox(writerId = 'test-device') {
  const profiles = new Map();
  const records = new Map();
  let nextSequence = 1;
  let removeError;
  const adapter = {
    writerId,
    async loadProfile(uid) { return structuredClone(profiles.get(uid) ?? null); },
    async saveProfile(uid, profile) { profiles.set(uid, structuredClone(profile)); },
    async append(uid, change) {
      const record = { ...structuredClone(change), uid, seq: nextSequence++ };
      records.set(record.seq, record);
      return structuredClone(record);
    },
    async list(uid) {
      return structuredClone([...records.values()].filter(record => record.uid === uid));
    },
    async remove(uid, seq) {
      if (removeError) {
        const error = removeError;
        removeError = undefined;
        throw error;
      }
      return records.get(seq)?.uid === uid && records.delete(seq);
    },
  };
  return {
    async open() { return adapter; },
    pending: adapter.list,
    failNextRemoval() { removeError = new Error('Local storage write failed'); },
  };
}

function openTab(store, {
  sendSignInLinkToEmail,
  signInWithEmailLink,
  signInWithPopup,
  linkWithPopup,
  href = 'https://tracker.test/',
  outbox,
  online = true,
  standalone = false,
  authDomain = 'auth.tracker.test',
} = {}) {
  const elements = new Map();
  for (const match of html.matchAll(/\bid="([^"]+)"/g)) elements.set(match[1], new Element());
  const sections = Array.from(html.matchAll(/<section\s+data-page="([^"]+)"/g), ([, page]) => {
    const section = new Element();
    section.setAttribute('data-page', page);
    return section;
  });
  const element = id => {
    assert.ok(elements.has(id), `Missing element #${id}`);
    return elements.get(id);
  };
  const document = {
    getElementById: element,
    createElement: () => new Element(),
    createElementNS: () => new Element(),
    querySelectorAll(selector) {
      if (selector === '#pad button') return element('pad').children;
      if (selector === 'section[data-page]') return sections;
      return [];
    },
    documentElement: new Element(),
  };
  const db = store.connect();
  let authChanged;
  let signOutCount = 0;
  let time = clockTime;
  class TabDate extends Date {
    constructor(...args) { super(...(args.length ? args : [time])); }
    static now() { return time; }
  }
  const intervals = [];
  const location = new URL(href);
  const history = { replaceState(state, title, url) { location.href = new URL(url, location).href; } };
  function emitUser(user) {
    auth.currentUser = user;
    authChanged(user);
  }
  const auth = {
    currentUser: null,
    isSignInWithEmailLink(url) {
      const { searchParams } = new URL(url);
      return searchParams.get('mode') === 'signIn' && searchParams.has('oobCode');
    },
    onAuthStateChanged(callback) { authChanged = callback; },
    sendSignInLinkToEmail,
    async signInWithEmailLink(email, link) {
      const result = await signInWithEmailLink(email, link);
      emitUser(result.user);
      return result;
    },
    async signInWithPopup(provider) {
      const result = await signInWithPopup(provider);
      emitUser(result.user);
      return result;
    },
    async signOut() {
      signOutCount++;
      emitUser(null);
    },
  };
  class GoogleAuthProvider {
    constructor() { this.providerId = 'google.com'; }
    setCustomParameters(parameters) {
      this.parameters = parameters;
      return this;
    }
  }
  const firebase = { initializeApp() {}, auth: () => auth, firestore: () => db };
  firebase.auth.GoogleAuthProvider = GoogleAuthProvider;
  const stored = new Map();
  const localStorage = {
    getItem: key => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, String(value)),
    removeItem: key => stored.delete(key),
  };
  const windowEvents = new Map();
  const window = {
    firebase,
    FIREBASE_CONFIG: { apiKey: 'test-key', authDomain },
    TrackerOutbox: outbox,
    navigator: { onLine: online },
    matchMedia: query => ({ matches: standalone && query === '(display-mode: standalone)' }),
    addEventListener(name, callback) {
      if (!windowEvents.has(name)) windowEvents.set(name, []);
      windowEvents.get(name).push(callback);
    },
    scrollTo() {},
  };
  script.runInNewContext({
    Date: TabDate,
    URL,
    document,
    firebase,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    history,
    localStorage,
    location,
    window,
    setTimeout() { return 1; },
    clearTimeout() {},
    setInterval(callback) { intervals.push(callback); },
  });

  return {
    prepareSignIn() { emitUser(null); },
    clickGoogle() { element('auth-google').click(); },
    googleDisabled: () => element('auth-google').disabled,
    emailOptionsOpen: () => !!element('auth-email-options').open,
    clickLinkGoogle() { element('link-google').click(); },
    linkGoogleVisible: () => !element('link-google').hidden,
    activeUid: () => auth.currentUser?.uid,
    submitEmail(email) {
      element('auth-email').value = email;
      element('auth-form').dispatch('submit');
    },
    pasteSignInLink(url) {
      element('auth-link').value = url;
      element('auth-link-form').dispatch('submit');
    },
    linkFallbackVisible: () => !element('auth-link-fallback').hidden,
    authMessage: () => element('auth-msg').textContent,
    authHeading: () => element('h-auth').textContent,
    href: () => location.href,
    advance(ms) { time += ms; intervals.forEach(callback => callback()); },
    profileVisible: () => !element('who').hidden,
    submitProfile(name) {
      element('who-name').value = name;
      element('who-form').dispatch('submit');
    },
    visiblePages: () => sections.filter(section => !section.hidden).map(section => section.getAttribute('data-page')),
    signIn(uid, properties = {}) {
      const user = {
        uid,
        email: uid + '@example.test',
        emailVerified: true,
        providerData: [{ providerId: 'password' }],
        ...properties,
      };
      if (linkWithPopup) {
        user.linkWithPopup = async provider => {
          const result = await linkWithPopup(provider, user);
          Object.assign(user, result.user);
          return result;
        };
      }
      emitUser(user);
    },
    signOut() { element('signout').click(); },
    signOutCount: () => signOutCount,
    snapshot: db.emitSnapshot,
    rejectSnapshot: db.rejectSnapshot,
    setOnline(onLine) {
      window.navigator.onLine = onLine;
      const name = onLine ? 'online' : 'offline';
      for (const callback of windowEvents.get(name) || []) callback({ type: name });
    },
    close: db.disconnect,
    setButton: reps => element('pad').children[reps - 1],
    undo: () => element('undo').click(),
    retrySave: () => element('retry-save'),
    retrySync: () => element('retry-sync'),
    total: () => Number(element('total').textContent),
  };
}

test('keeps saved sets when the user logs immediately after signing in', async () => {
  const store = memoryFirestore({ a: { name: 'A', days: { [today]: [7], [previousDay]: [5] } } });
  const tab = openTab(store);
  tab.prepareSignIn();
  assert.deepEqual(tab.visiblePages(), []);
  tab.signIn('a');

  assert.equal(tab.setButton(4).disabled, true);
  tab.setButton(4).click();
  tab.snapshot(true);
  assert.equal(tab.setButton(4).disabled, true);
  tab.setButton(4).click();
  assert.deepEqual(store.writes, []);

  tab.snapshot(false);
  assert.deepEqual(tab.visiblePages(), ['today']);
  assert.equal(tab.total(), 7);
  assert.equal(tab.setButton(4).disabled, false);
  tab.setButton(4).click();
  await settle();
  assert.deepEqual(store.day('a'), [7, 4]);
  assert.deepEqual(store.day('a', previousDay), [5]);
  assert.equal(tab.total(), 11);
});

test('one Google sign-in opens the existing account and its recorded sets', async () => {
  const store = memoryFirestore({ a: { name: 'A', days: { [today]: [7, 4] } } });
  const popupProviders = [];
  let authorize;
  const tab = openTab(store, {
    signInWithPopup(provider) {
      popupProviders.push(provider.providerId);
      return new Promise(resolve => { authorize = resolve; });
    },
  });
  tab.prepareSignIn();
  assert.equal(tab.emailOptionsOpen(), false);
  tab.clickGoogle();
  assert.equal(tab.googleDisabled(), true);
  tab.clickGoogle();
  assert.deepEqual(popupProviders, ['google.com']);
  authorize({ user: { uid: 'a', email: 'a@example.test', providerData: [{ providerId: 'google.com' }] } });
  await settle();
  tab.snapshot(false);
  assert.equal(tab.activeUid(), 'a');
  assert.equal(tab.profileVisible(), false);
  assert.deepEqual(tab.visiblePages(), ['today']);
  assert.equal(tab.total(), 11);
  assert.deepEqual(store.writes, []);
});

test('opens the email sign-in option when a Google popup is blocked', async () => {
  const sent = [];
  const tab = openTab(memoryFirestore({}), {
    async signInWithPopup() {
      throw Object.assign(new Error('Popup blocked'), { code: 'auth/popup-blocked' });
    },
    async sendSignInLinkToEmail(email) { sent.push(email); },
  });
  tab.prepareSignIn();
  tab.clickGoogle();
  await settle();
  assert.equal(tab.emailOptionsOpen(), true);
  assert.match(tab.authMessage(), /Google|pop.?up/i);
  assert.deepEqual(tab.visiblePages(), []);
  tab.submitEmail('a@example.test');
  await settle();
  assert.deepEqual(sent, ['a@example.test']);
});

test('linking Google to the signed-in email account keeps its UID and sets', async () => {
  const store = memoryFirestore({ a: { name: 'A', days: { [today]: [7] } } });
  const links = [];
  const tab = openTab(store, {
    async linkWithPopup(provider, user) {
      assert.equal(provider.parameters.prompt, 'select_account');
      links.push({ provider: provider.providerId, uid: user.uid });
      return { user: { uid: user.uid, providerData: [...user.providerData, { providerId: 'google.com' }] } };
    },
  });
  tab.signIn('a');
  tab.snapshot(false);
  assert.equal(tab.linkGoogleVisible(), true);
  tab.clickLinkGoogle();
  await settle();
  assert.deepEqual(links, [{ provider: 'google.com', uid: 'a' }]);
  assert.equal(tab.activeUid(), 'a');
  assert.equal(tab.total(), 7);
  assert.equal(tab.linkGoogleVisible(), false);
  assert.deepEqual(store.writes, []);
  tab.setButton(4).click();
  await settle();
  assert.deepEqual(store.day('a'), [7, 4]);
});

test('a Google credential already in use leaves both accounts and their sets intact', async () => {
  const store = memoryFirestore({
    a: { name: 'A', days: { [today]: [7] } },
    b: { name: 'B', days: { [today]: [9] } },
  });
  const tab = openTab(store, {
    async linkWithPopup() {
      throw Object.assign(new Error('Credential already in use'), { code: 'auth/credential-already-in-use' });
    },
  });
  tab.signIn('a');
  tab.snapshot(false);
  tab.clickLinkGoogle();
  await settle();
  assert.equal(tab.activeUid(), 'a');
  assert.equal(tab.total(), 7);
  assert.equal(tab.linkGoogleVisible(), true);
  assert.deepEqual(store.day('a'), [7]);
  assert.deepEqual(store.day('b'), [9]);
  assert.deepEqual(store.writes, []);
});

test('blocks duplicate sign-in requests in flight and explains an unauthorized domain', async () => {
  const store = memoryFirestore({});
  const sent = [];
  let rejectRequest;
  const tab = openTab(store, {
    sendSignInLinkToEmail(email, options) {
      sent.push({ email, options });
      return new Promise((resolve, reject) => { rejectRequest = reject; });
    },
  });
  tab.prepareSignIn();

  tab.submitEmail('member@example.test');
  tab.submitEmail('member@example.test');
  await settle();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].email, 'member@example.test');
  assert.equal(sent[0].options.url, 'https://tracker.test/');
  assert.equal(sent[0].options.handleCodeInApp, true);

  rejectRequest(Object.assign(new Error('Unauthorized domain'), { code: 'auth/unauthorized-domain' }));
  await settle();
  assert.match(tab.authMessage(), /tracker\.test.*Firebase/);
  assert.deepEqual(tab.visiblePages(), []);
});

test('waits before allowing the user to resend a sign-in link', async () => {
  const sent = [];
  const tab = openTab(memoryFirestore({}), {
    async sendSignInLinkToEmail(email) { sent.push(email); },
  });
  tab.prepareSignIn();
  tab.submitEmail('member@example.test');
  await settle();
  assert.equal(tab.authHeading(), 'Check your inbox');

  tab.advance(44_999);
  tab.submitEmail('member@example.test');
  assert.equal(sent.length, 1);
  tab.advance(1);
  tab.submitEmail('member@example.test');
  await settle();
  assert.equal(sent.length, 2);
});

test('confirms an email link on another device and saves a missing profile without clearing history', async () => {
  const store = memoryFirestore({ a: { days: { [today]: [7] } } });
  const href = 'https://tracker.test/?mode=signIn&oobCode=local-code#today';
  const tab = openTab(store, {
    href,
    async signInWithEmailLink(email, link) {
      assert.equal(email, 'member@example.test');
      assert.equal(link, href);
      return { user: { uid: 'a', email } };
    },
  });

  tab.prepareSignIn();
  assert.equal(tab.authHeading(), 'Confirm your email');
  assert.deepEqual(tab.visiblePages(), []);
  tab.submitEmail('member@example.test');
  await settle();
  assert.equal(tab.href(), 'https://tracker.test/#today');
  tab.snapshot(false);
  assert.equal(tab.profileVisible(), true);
  assert.deepEqual(tab.visiblePages(), []);
  assert.equal(tab.setButton(4).disabled, true);

  tab.submitProfile('A');
  await settle();
  assert.equal(tab.profileVisible(), false);
  assert.deepEqual(tab.visiblePages(), ['today']);
  assert.equal(tab.setButton(4).disabled, false);
  assert.deepEqual(store.day('a'), [7]);
  assert.equal(tab.total(), 7);
});

test('the installed tracker completes a pasted sign-in link without changing the page URL', async () => {
  const store = memoryFirestore({ a: { name: 'A', days: { [today]: [7] } } });
  const href = 'https://tracker.test/#today';
  const link = 'https://tracker.test/?mode=signIn&oobCode=local-code';
  const confirmations = [];
  const tab = openTab(store, {
    href,
    standalone: true,
    async signInWithEmailLink(email, candidate) {
      confirmations.push({ email, candidate });
      return { user: { uid: 'a', email } };
    },
  });
  tab.prepareSignIn();
  assert.equal(tab.linkFallbackVisible(), true);
  tab.pasteSignInLink(link);
  assert.equal(tab.authHeading(), 'Confirm your email');
  assert.equal(tab.linkFallbackVisible(), false);

  tab.submitEmail('member@example.test');
  await settle();
  tab.snapshot(false);
  assert.deepEqual(confirmations, [{ email: 'member@example.test', candidate: link }]);
  assert.deepEqual(tab.visiblePages(), ['today']);
  assert.equal(tab.total(), 7);
  assert.equal(tab.href(), href);
});

test('the installed tracker accepts Firebase links only when they return to this tracker', async () => {
  const store = memoryFirestore({});
  const confirmations = [];
  const tab = openTab(store, {
    standalone: true,
    async signInWithEmailLink(email, link) {
      confirmations.push(link);
      return { user: { uid: 'a', email } };
    },
  });
  tab.prepareSignIn();
  const action = '?mode=signIn&oobCode=local-code';
  const firebaseLink = 'https://auth.tracker.test/__/auth/action' + action;
  for (const unrelated of [
    'https://unrelated.test/' + action,
    firebaseLink + '&continueUrl=https%3A%2F%2Funrelated.test%2F',
  ]) {
    tab.pasteSignInLink(unrelated);
    assert.equal(tab.authHeading(), 'Sign in');
    assert.match(tab.authMessage(), /sign-in link for this tracker/);
    assert.equal(tab.linkFallbackVisible(), true);
  }
  assert.deepEqual(confirmations, []);
  const expected = firebaseLink + '&continueUrl=https%3A%2F%2Ftracker.test%2F';
  tab.pasteSignInLink(expected);
  assert.equal(tab.authHeading(), 'Confirm your email');
  tab.submitEmail('member@example.test');
  await settle();
  assert.deepEqual(confirmations, [expected]);
});

test('keeps both sets when two tabs log the same number of reps together', async () => {
  const store = memoryFirestore({ a: { name: 'A', days: { [today]: [7] } } });
  const first = openTab(store);
  const second = openTab(store);
  for (const tab of [first, second]) {
    tab.signIn('a');
    tab.snapshot(false);
  }

  first.setButton(4).click();
  second.setButton(4).click();
  await settle();
  assert.deepEqual(store.day('a'), [7, 4, 4]);
  assert.equal(store.retries(), 1);
  assert.equal(first.total(), 15);
  assert.equal(second.total(), 15);
});

test('preserves sets beyond the dashboard display limit when appending a set', async () => {
  const previous = Array(2_001).fill(1);
  const store = memoryFirestore({ a: { name: 'A', days: { [today]: previous } } });
  const tab = openTab(store);
  tab.signIn('a');
  tab.snapshot(false);
  tab.setButton(4).click();
  await settle();
  assert.deepEqual(store.day('a'), [...previous, 4]);
});

test('retries a failed save without duplicating the queued sets', async () => {
  const store = memoryFirestore({ a: { name: 'A', days: { [today]: [7] } } });
  const tab = openTab(store);
  tab.signIn('a');
  tab.snapshot(false);

  store.failNextCommit();
  tab.setButton(4).click();
  tab.setButton(6).click();
  await settle();
  assert.deepEqual(store.day('a'), [7]);
  assert.equal(tab.retrySave().hidden, false);

  tab.retrySave().click();
  await settle();
  assert.deepEqual(store.day('a'), [7, 4, 6]);
  assert.equal(tab.retrySave().hidden, true);
  assert.equal(tab.total(), 17);
});

async function firstSaveIsPending(save) {
  await Promise.race([
    save.reached,
    settle().then(() => assert.fail('The first save never entered a transaction')),
  ]);
}

test('does not undo a newer set saved in another tab', async () => {
  const store = memoryFirestore({ a: { name: 'A', days: { [today]: [7, 4] } } });
  const first = openTab(store);
  const second = openTab(store);
  for (const tab of [first, second]) {
    tab.signIn('a');
    tab.snapshot(false);
  }

  const save = store.pauseNextCommit();
  first.undo();
  await firstSaveIsPending(save);
  try {
    second.setButton(6).click();
    await settle();
  } finally {
    save.release();
    await settle();
  }
  assert.deepEqual(store.day('a'), [7, 4, 6]);
  assert.equal(first.total(), 17);
});

test('finishes the active account’s queued saves before signing out', async () => {
  const store = memoryFirestore({ a: { name: 'A', days: { [today]: [7] } } });
  const tab = openTab(store);
  tab.signIn('a');
  tab.snapshot(false);

  const save = store.pauseNextCommit();
  tab.setButton(4).click();
  await firstSaveIsPending(save);
  tab.setButton(6).click();
  tab.signOut();

  try {
    assert.equal(tab.signOutCount(), 0);
    assert.deepEqual(store.day('a'), [7]);
  } finally {
    save.release();
    await settle();
  }
  assert.deepEqual(store.day('a'), [7, 4, 6]);
  assert.equal(tab.signOutCount(), 1);

  tab.signIn('a');
  tab.snapshot(false);
  assert.equal(tab.total(), 17);
});

test('keeps both accounts’ sets when another tab changes the account during a save', async () => {
  const store = memoryFirestore({
    a: { name: 'A', days: { [today]: [7] } },
    b: { name: 'B', days: { [today]: [9, 2] } },
  });
  const tab = openTab(store);
  tab.signIn('a');
  tab.snapshot(false);

  const save = store.pauseNextCommit();
  tab.setButton(4).click();
  await firstSaveIsPending(save);
  tab.setButton(6).click();
  tab.signIn('b');
  tab.snapshot(false);

  try {
    assert.equal(tab.total(), 11);
    tab.setButton(3).click();
    await settle();
    assert.deepEqual(store.day('b'), [9, 2, 3]);
  } finally {
    save.release();
    await settle();
  }
  assert.deepEqual(store.day('a'), [7, 4]);
  assert.deepEqual(store.writes, ['b', 'a']);
  assert.deepEqual(store.day('b'), [9, 2, 3]);
  assert.equal(tab.total(), 14);

  tab.signIn('a');
  tab.snapshot(false);
  await settle();
  assert.deepEqual(store.day('a'), [7, 4, 6]);
  assert.deepEqual(store.day('b'), [9, 2, 3]);
  assert.deepEqual(store.writes, ['b', 'a', 'a']);
  assert.equal(tab.total(), 17);
});

test('keeps offline sets through a reload and syncs them when the connection returns', async () => {
  const store = memoryFirestore({ a: { name: 'A', days: { [today]: [7] } } });
  const outbox = memoryOutbox();
  const first = openTab(store, { outbox });
  first.signIn('a');
  first.snapshot(false);
  await settle();

  first.setOnline(false);
  first.setButton(4).click();
  await settle();
  assert.equal(first.total(), 11);
  assert.deepEqual(store.day('a'), [7]);
  assert.deepEqual((await outbox.pending('a')).map(record => record.reps), [4]);
  first.close();

  const reloaded = openTab(store, { outbox, online: false });
  reloaded.signIn('a');
  reloaded.snapshot(true);
  await settle();
  assert.deepEqual(reloaded.visiblePages(), ['today']);
  assert.equal(reloaded.total(), 11);
  reloaded.setButton(6).click();
  await settle();
  assert.equal(reloaded.total(), 17);
  assert.deepEqual(store.writes, []);

  reloaded.setOnline(true);
  reloaded.snapshot(false);
  await settle();
  assert.deepEqual(store.day('a'), [7, 4, 6]);
  assert.deepEqual(await outbox.pending('a'), []);
  assert.equal(reloaded.total(), 17);
  reloaded.snapshot(false);
  await settle();
  assert.deepEqual(store.day('a'), [7, 4, 6]);
});

test('does not reapply a committed set when clearing its local record fails', async () => {
  const store = memoryFirestore({ a: { name: 'A', days: { [today]: [7] } } });
  const outbox = memoryOutbox();
  const tab = openTab(store, { outbox });
  tab.signIn('a');
  tab.snapshot(false);
  await settle();

  outbox.failNextRemoval();
  tab.setButton(4).click();
  await settle();
  assert.deepEqual(store.day('a'), [7, 4]);
  assert.equal((await outbox.pending('a')).length, 1);
  assert.equal(tab.total(), 11);
  assert.equal(tab.retrySync().hidden, false);

  tab.retrySync().click();
  await settle();
  assert.deepEqual(store.day('a'), [7, 4]);
  assert.deepEqual(store.writes, ['a']);
  assert.deepEqual(await outbox.pending('a'), []);
  assert.equal(tab.total(), 11);
});

test('two tabs drain the same device outbox without duplicating identical sets', async () => {
  const store = memoryFirestore({ a: { name: 'A', days: { [today]: [7] } } });
  const outbox = memoryOutbox();
  const profile = openTab(store, { outbox });
  profile.signIn('a');
  profile.snapshot(false);
  await settle();
  profile.close();

  const tabs = [openTab(store, { outbox, online: false }), openTab(store, { outbox, online: false })];
  for (const tab of tabs) tab.signIn('a');
  await settle();
  for (const tab of tabs) tab.setButton(4).click();
  await settle();
  assert.deepEqual((await outbox.pending('a')).map(record => record.reps), [4, 4]);

  const save = store.pauseNextCommit();
  for (const tab of tabs) {
    tab.setOnline(true);
    tab.snapshot(false);
  }
  try {
    await firstSaveIsPending(save);
    await settle();
  } finally {
    save.release();
    await settle();
  }
  assert.deepEqual(store.day('a'), [7, 4, 4]);
  assert.equal(store.retries(), 1);
  assert.deepEqual(store.writes, ['a']);
  assert.deepEqual(await outbox.pending('a'), []);
  assert.deepEqual(tabs.map(tab => tab.total()), [15, 15]);
});

test('an offline account switch loads only the active account’s profile and queue', async () => {
  const store = memoryFirestore({
    a: { name: 'A', days: { [today]: [7] } },
    b: { name: 'B', days: { [today]: [9] } },
  });
  const outbox = memoryOutbox();
  const tab = openTab(store, { outbox });
  for (const uid of ['b', 'a']) {
    tab.signIn(uid);
    tab.snapshot(false);
    await settle();
  }

  tab.setOnline(false);
  tab.setButton(4).click();
  await settle();
  assert.equal(tab.total(), 11);
  tab.signIn('b');
  await settle();
  assert.equal(tab.total(), 9);
  tab.setButton(3).click();
  await settle();
  assert.equal(tab.total(), 12);

  tab.setOnline(true);
  tab.snapshot(false);
  await settle();
  assert.deepEqual(store.day('b'), [9, 3]);
  assert.deepEqual(store.day('a'), [7]);
  assert.deepEqual((await outbox.pending('a')).map(record => record.reps), [4]);

  tab.signIn('a');
  tab.snapshot(false);
  await settle();
  assert.deepEqual(store.day('a'), [7, 4]);
  assert.deepEqual(await outbox.pending('a'), []);
  assert.deepEqual(store.writes, ['b', 'a']);
});

test('an account without local history must connect before logging offline', async () => {
  const store = memoryFirestore({
    a: { name: 'A', days: { [today]: [7] } },
    b: { name: 'B', days: { [today]: [9] } },
  });
  const outbox = memoryOutbox();
  const tab = openTab(store, { outbox });
  tab.signIn('a');
  tab.snapshot(false);
  await settle();

  tab.setOnline(false);
  tab.signIn('b');
  tab.snapshot(true);
  await settle();
  assert.deepEqual(tab.visiblePages(), []);
  assert.equal(tab.setButton(4).disabled, true);
  tab.setButton(4).click();
  assert.deepEqual(await outbox.pending('b'), []);
  assert.deepEqual(store.writes, []);

  tab.setOnline(true);
  tab.snapshot(false);
  await settle();
  assert.deepEqual(tab.visiblePages(), ['today']);
  assert.equal(tab.total(), 9);
  assert.equal(tab.setButton(4).disabled, false);
});

test('a Firestore permission denial keeps cached profile data and set entry out of view', async () => {
  const store = memoryFirestore({ a: { name: 'A', days: { [today]: [7] } } });
  const outbox = memoryOutbox();
  const first = openTab(store, { outbox });
  first.signIn('a');
  first.snapshot(false);
  await settle();
  first.close();

  const reloaded = openTab(store, { outbox, online: false });
  reloaded.signIn('a');
  await settle();
  assert.equal(reloaded.total(), 7);
  assert.deepEqual(reloaded.visiblePages(), ['today']);
  reloaded.setOnline(true);
  reloaded.rejectSnapshot('permission-denied');
  await settle();
  assert.deepEqual(reloaded.visiblePages(), []);
  assert.equal(reloaded.setButton(4).disabled, true);
  reloaded.setOnline(false);
  await settle();
  assert.deepEqual(reloaded.visiblePages(), []);
  reloaded.setButton(4).click();
  assert.deepEqual(await outbox.pending('a'), []);
});

test('independent device queues preserve sets with the same local sequence number', async () => {
  const store = memoryFirestore({ a: { name: 'A', days: { [today]: [7] } } });
  const devices = ['first-device', 'second-device'].map(writerId => {
    const outbox = memoryOutbox(writerId);
    return { outbox, tab: openTab(store, { outbox }) };
  });
  for (const { tab } of devices) {
    tab.signIn('a');
    tab.snapshot(false);
  }
  await settle();
  for (const { tab } of devices) {
    tab.setOnline(false);
    tab.setButton(4).click();
  }
  await settle();
  for (const { outbox } of devices) {
    assert.equal((await outbox.pending('a'))[0].seq, 1);
  }

  for (const { tab } of devices) {
    tab.setOnline(true);
    tab.snapshot(false);
  }
  await settle();
  assert.deepEqual(store.day('a'), [7, 4, 4]);
  assert.deepEqual(devices.map(({ tab }) => tab.total()), [15, 15]);
  for (const { outbox } of devices) assert.deepEqual(await outbox.pending('a'), []);
});
