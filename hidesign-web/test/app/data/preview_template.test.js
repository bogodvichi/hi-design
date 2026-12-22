'use strict';

const assert = require('assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { previewNavigation } = require('../../../../packages/components/src/preview-navigation.ts');

describe('test/app/data/preview_template.test.js', () => {
  function createNavigationFixture(files, overview) {
    const script = previewNavigation.script;
    const messages = [];
    const handlers = new Map();
    const parent = { postMessage: message => messages.push(message) };
    function createElement() {
      const classes = new Set();
      return {
        classes,
        classList: { toggle: (name, active) => active ? classes.add(name) : classes.delete(name) },
        addEventListener() {},
        appendChild() {},
        querySelector: () => ({}),
        setAttribute() {},
      };
    }
    const elements = Object.fromEntries(['sidebar', 'fabBtn', 'collapseBtn', 'sidebarList', 'previewHeader']
      .map(id => [id, createElement()]));
    const context = {
      URL,
      location: { href: 'https://example.test/preview' },
      document: { createElement, getElementById: id => elements[id], addEventListener() {} },
      window: { parent, addEventListener: (type, handler) => handlers.set(type, handler) },
    };
    vm.runInNewContext(script, context);
    const navigation = context.mountPreviewNavigation(files, overview, () => {}, false);
    const send = (type, source = parent) => handlers.get('message')({ source, data: { type } });
    return { elements, messages, navigation, send };
  }

  const home = { name: 'Home', url: '/home.html', referenceId: 'home' };

  it('hides the page list when the share has only one switchable page', () => {
    const { elements, messages, navigation, send } = createNavigationFixture([home, { name: 'Unavailable' }]);
    assert(elements.fabBtn.classes.has('hidden'));
    assert.strictEqual(navigation.initial.file, home);
    send('od:preview-navigation-connect');
    send('od:preview-navigation-toggle');
    assert.strictEqual(messages.at(-1).available, false);
    assert.strictEqual(messages.at(-1).expanded, false);
    assert(!elements.sidebar.classes.has('expanded'));
  });

  it('shows the page list when the share has more than one switchable page', () => {
    const { elements } = createNavigationFixture([home, { name: 'Settings', url: '/settings.html' }]);
    assert(!elements.fabBtn.classes.has('hidden'));
    assert(!elements.sidebar.classes.has('expanded'));
  });

  it('hands a single-result directory to the embedding presentation toolbar', () => {
    const overview = { directory: [{ kind: 'reference', id: 'home' }] };
    const { elements, messages, send } = createNavigationFixture([home], overview);
    assert(elements.sidebar.classes.has('expanded'));
    assert(!elements.fabBtn.classes.has('hidden'));

    send('od:preview-navigation-connect', {});
    assert.strictEqual(messages.length, 0);
    send('od:preview-navigation-connect');
    assert.strictEqual(messages.at(-1).available, true);
    assert.strictEqual(messages.at(-1).expanded, true);
    assert.strictEqual(elements.collapseBtn.hidden, true);
    send('od:preview-navigation-toggle');
    assert.strictEqual(messages.at(-1).expanded, false);
    assert(!elements.sidebar.classes.has('expanded'));
    assert(elements.fabBtn.classes.has('hidden'));
  });

  it('uses the same normalized display-name avatar color as the web app', () => {
    const templatePath = path.join(__dirname, '../../../app/data/preview_template.html');
    const template = fs.readFileSync(templatePath, 'utf8');
    const start = template.indexOf("var AVATAR_FALLBACK = 'hsl(210, 65%, 65%)';");
    const end = template.indexOf('// First character of the name', start);

    assert(start >= 0, 'avatar color block should exist');
    assert(end > start, 'avatar color block should have a stable end marker');

    const context = {};
    vm.runInNewContext(template.slice(start, end), context);

    assert.strictEqual(context.avatarColorForDisplayName('张佳雯5'), 'hsl(313, 88%, 46%)');
    assert.strictEqual(
      context.avatarColorForDisplayName('  ＡＬＩＣＥ  '),
      context.avatarColorForDisplayName('alice')
    );
    assert.strictEqual(context.avatarColorForDisplayName(''), 'hsl(210, 65%, 65%)');
    assert(!template.includes('AVATAR_PALETTE'));
    assert(!template.includes('avatarColorFor(authorName)'));
    assert(!template.includes('avatarColorFor(replyAuthorName)'));
  });

  it('renders comment author avatars and shows replies only as a count', () => {
    const templatePath = path.join(__dirname, '../../../app/data/preview_template.html');
    const template = fs.readFileSync(templatePath, 'utf8');

    assert(template.includes('var MEMBER_AVATARS = /*MEMBER_AVATARS_DATA*/{};'));
    assert(template.includes('appendCommentAvatar(avatar, comment);'));
    assert(template.includes('appendPopupComment(doc, body, reply, true);'));
    assert(template.includes('comment.authorMemberId || comment.memberId'));
    assert(template.includes('image.onerror = function() { image.remove(); };'));
    assert(template.includes('.comment-avatar > img'));
    assert(template.includes('.comment-card-reply-count'));
    assert(template.includes('replies.length + \' 条回复\''));
    assert(template.includes('location.textContent = [comment.filePath, commentTargetType(comment)]'));
    assert(!template.includes('.comment-replies-container'));
  });

  it('resolves avatars for every comment author before falling back to the member map', () => {
    const templatePath = path.join(__dirname, '../../../app/data/preview_template.html');
    const template = fs.readFileSync(templatePath, 'utf8');
    const start = template.indexOf('// avatar-resolution:start');
    const end = template.indexOf('// avatar-resolution:end');

    assert(start >= 0, 'avatar resolution block should exist');
    assert(end > start, 'avatar resolution block should have a stable end marker');

    const context = {
      URL,
      location: {
        origin: 'https://share.example',
        pathname: '/gateway/hdw/share/token/',
      },
      MEMBER_AVATARS: {
        'member-map': '/avatars/member-map.png',
        'member-author-map': '/avatars/member-author-map.png',
        'member-author-preferred': '/avatars/member-author-preferred.png',
      },
    };
    vm.runInNewContext(template.slice(start, end), context);

    assert.strictEqual(
      context.commentAvatarUrl({
        memberId: 'member-map',
        authorAvatarUrl: '/avatars/comment-author.png',
      }),
      '/avatars/comment-author.png'
    );
    assert.strictEqual(
      context.commentAvatarUrl({ memberId: 'member-map', avatarUrl: '/avatars/comment.png' }),
      '/avatars/comment.png'
    );
    assert.strictEqual(
      context.commentAvatarUrl({ memberId: 'member-map' }),
      '/avatars/member-map.png'
    );
    assert.strictEqual(
      context.commentAvatarUrl({ authorMemberId: 'member-author-map' }),
      '/avatars/member-author-map.png'
    );
    assert.strictEqual(
      context.commentAvatarUrl({
        memberId: 'member-map',
        authorMemberId: 'member-author-preferred',
      }),
      '/avatars/member-author-preferred.png'
    );
    assert.strictEqual(context.commentAvatarUrl({}), '');
    const digest = 'a'.repeat(64);
    const expected = 'https://share.example/gateway/hdw/api/community/avatar/' + digest;
    assert.strictEqual(context.shareAvatarUrl('../api/community/avatar/' + digest), expected);
    assert.strictEqual(context.commentAvatarUrl({
      live: true,
      authorAvatarUrl: '/avatars/from-snapshot.png',
      avatarUrl: 'http://share.example/hdw/api/community/avatar/' + digest,
    }), expected);
  });

  it('counts top-level comments without including replies', () => {
    const templatePath = path.join(__dirname, '../../../app/data/preview_template.html');
    const template = fs.readFileSync(templatePath, 'utf8');
    const start = template.indexOf('// comment-count:start');
    const end = template.indexOf('// comment-count:end');

    assert(start >= 0, 'comment count block should exist');
    assert(end > start, 'comment count block should have a stable end marker');

    const context = {};
    vm.runInNewContext(template.slice(start, end), context);
    const comments = [
      { id: 'root-open', status: 'open' },
      { id: 'root-resolved', status: 'resolved' },
      { id: 'reply', parentId: 'root-open', status: 'open' },
      { id: 'nested-reply', parentId: 'reply', status: 'open' },
      null,
    ];

    assert.strictEqual(context.countTopLevelComments(comments), 2);
    assert.strictEqual(context.countTopLevelComments([]), 0);
    assert.strictEqual(context.countTopLevelComments(null), 0);
    assert(context.isTopLevelComment(comments[0]));
    assert(!context.isTopLevelComment(comments[2]));
    assert(template.includes('updateCommentFabBadge(countTopLevelComments(comments));'));
    assert(template.includes('comments.filter(isTopLevelComment)'));
    assert(template.includes("return c.status === 'open' && isTopLevelComment(c);"));
  });

  it('keeps overview comment counts on the selected reference when file paths collide', () => {
    const templatePath = path.join(__dirname, '../../../app/data/preview_template.html');
    const template = fs.readFileSync(templatePath, 'utf8');
    const start = template.indexOf('      function updateSidebarBadges()');
    const end = template.indexOf('      window.addEventListener', start);
    assert(start >= 0 && end > start, 'sidebar badge updater should have a stable boundary');

    function sidebarItem(filePath, referenceId) {
      let badge = null;
      return {
        getAttribute(name) {
          if (name === 'data-filepath') return filePath;
          if (name === 'data-referenceid') return referenceId;
          return null;
        },
        querySelector() { return badge; },
        appendChild(value) { badge = value; },
        get badge() { return badge; },
      };
    }

    const selected = sidebarItem('preview-dist/index.html', 'selected-reference');
    const other = sidebarItem('preview-dist/index.html', 'other-reference');
    const context = {
      OVERVIEW: { title: 'Fixture' },
      currentOverviewFile: { referenceId: 'selected-reference' },
      sidebarList: { querySelectorAll: () => [ selected, other ] },
      document: { createElement: () => ({ className: '', textContent: '' }) },
      getCommentsForPage(filePath) {
        return filePath === 'preview-dist/index.html'
          ? [ { status: 'open', parentId: undefined } ]
          : [];
      },
      isTopLevelComment: comment => !comment.parentId,
    };
    vm.runInNewContext(template.slice(start, end), context);

    context.updateSidebarBadges();

    assert.strictEqual(selected.badge && selected.badge.textContent, 1);
    assert.strictEqual(other.badge, null);
  });

  it('positions a unique visible mark using current geometry and rejects duplicate or legacy targets', () => {
    const template = fs.readFileSync(path.join(__dirname, '../../../app/data/preview_template.html'), 'utf8');
    const start = template.indexOf('// pin-point:start');
    const end = template.indexOf('// pin-point:end');
    assert(start >= 0 && end > start);
    const context = { sharedAnchorBridge: false };
    vm.runInNewContext(template.slice(start, end), context);

    let left = 100;
    let duplicates = false;
    let obscured = false;
    const target = {
      closest: () => null,
      getBoundingClientRect: () => ({ left, top: 50, width: 50, height: 60 }),
      contains: hit => hit === target,
    };
    const doc = {
      defaultView: {
        innerWidth: 800, innerHeight: 600, scrollX: 8, scrollY: 20,
        getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
      },
      querySelectorAll(selector) {
        assert.equal(selector, '[data-comment-anchor="hero"]');
        return duplicates ? [target, target] : [target];
      },
      elementFromPoint: () => obscured ? null : target,
    };
    const comment = { position: { anchorId: 'hero', width: 100, height: 120, mx: 20, my: 40 } };
    const point = context.commentPinPoint(comment, doc);
    assert.equal(point.x, 118);
    assert.equal(point.y, 90);
    left = 140;
    assert.equal(context.commentPinPoint(comment, doc).x, 158);
    obscured = true;
    assert.equal(context.commentPinPoint(comment, doc), null);
    obscured = false;
    duplicates = true;
    assert.equal(context.commentPinPoint(comment, doc), null);
    assert.equal(context.commentPinPoint({ selector: '#hero', position: { x: 10, y: 50 } }, doc), null);
  });

  it('resynchronizes comment anchors when the iframe or window size changes', () => {
    const templatePath = path.join(__dirname, '../../../app/data/preview_template.html');
    const template = fs.readFileSync(templatePath, 'utf8');

    assert.match(template, /window.addEventListener\('resize', scheduleCommentPinSync\)/);
    assert(template.includes("iframe.contentWindow.addEventListener('resize', scheduleCommentPinSync);"));
    assert(template.includes('new ResizeObserver(scheduleCommentPinSync)'));
    assert(template.includes('syncCommentPinPositions(doc, currentFilePath ? getCommentsForPage(currentFilePath) : []);'));
  });

  it('refreshes fallback pins for custom visibility attributes', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../../app/data/preview_template.html'), 'utf8');
    const start = source.indexOf('commentStateObserver = new MutationObserver');
    let updates = 0;
    vm.runInNewContext(source.slice(start, source.indexOf("doc.addEventListener('click'", start)), {
      doc: { body: {} },
      scheduleCommentPinSync() { updates++; },
      MutationObserver: class {
        constructor(callback) { this.callback = callback; }
        observe(_, options) {
          assert(options.attributes && options.subtree && !options.attributeFilter);
          this.callback([{ type: 'attributes', attributeName: 'data-custom' }]);
        }
      },
    });
    assert.strictEqual(updates, 1);
  });

  it('isolates page comment pins and popup styles in a closed shadow root', () => {
    const templatePath = path.join(__dirname, '../../../app/data/preview_template.html');
    const template = fs.readFileSync(templatePath, 'utf8');

    assert(template.includes('var commentPinRoots = new WeakMap();'));
    assert(template.includes("container.attachShadow({ mode: 'closed' })"));
    assert(template.includes('commentPinRoots.set(container, pinRoot);'));
    assert(template.includes('pinRoot.appendChild(style);'));
    assert(template.includes('pinRoot.appendChild(pin);'));
    assert(template.includes('var pins = getCommentPins(doc);'));
    assert(template.includes('Array.prototype.find.call(getCommentPins(doc)'));
    assert(!template.includes('doc.head.appendChild(style)'));
    assert(!template.includes("doc.querySelectorAll('.__comment_pin__')"));
  });

  it('keeps comment popups inside the visible iframe area after scrolling', () => {
    const templatePath = path.join(__dirname, '../../../app/data/preview_template.html');
    const template = fs.readFileSync(templatePath, 'utf8');
    const start = template.indexOf('// popup-position:start');
    const end = template.indexOf('// popup-position:end');

    assert(start >= 0, 'popup position block should exist');
    assert(end > start, 'popup position block should have a stable end marker');

    const context = {};
    vm.runInNewContext(template.slice(start, end), context);

    const noScroll = context.commentPopupPosition(
      { x: 700, y: 450 },
      { width: 320, height: 180 },
      { width: 800, height: 600 },
      { x: 0, y: 0 }
    );
    assert.strictEqual(noScroll.left, 358);
    assert.strictEqual(noScroll.top, 286);

    const afterScroll = context.commentPopupPosition(
      { x: 700, y: 1050 },
      { width: 320, height: 180 },
      { width: 800, height: 600 },
      { x: 0, y: 1000 }
    );
    assert.strictEqual(afterScroll.left, 358);
    assert.strictEqual(afterScroll.top, 1038);

    const flippedAtBottom = context.commentPopupPosition(
      { x: 700, y: 1600 },
      { width: 320, height: 180 },
      { width: 800, height: 600 },
      { x: 0, y: 1000 }
    );
    assert.strictEqual(flippedAtBottom.left, 358);
    assert.strictEqual(flippedAtBottom.top, 1408);
  });
});
