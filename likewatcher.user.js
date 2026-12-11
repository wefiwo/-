// ==UserScript==
// @name         抓圖 Bot - X/IG/FB 按讚自動蒐集
// @namespace    ponytail
// @version      6.6
// @description  在 X、Instagram 或 Facebook 按讚符合角色 Hashtag 的貼文時，自動送去自己的 Discord 機器人後端收藏；X 上轉推、或按讚的貼文只標了遊戲名（#鳴潮）沒標角色時，彈出輸入框手動指定角色；Alt+Q/Alt+W 快捷鍵切換本機開關
// @match        https://x.com/*
// @match        https://twitter.com/*
// @match        https://www.instagram.com/*
// @match        https://instagram.com/*
// @match        https://www.facebook.com/*
// @match        https://facebook.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @connect      *
// @updateURL    https://raw.githubusercontent.com/wefiwo/-/main/likewatcher.user.js
// @downloadURL  https://raw.githubusercontent.com/wefiwo/-/main/likewatcher.user.js
// ==/UserScript==

(function () {
  "use strict";

  // 後端網址跟密鑰一樣存在 Tampermonkey 自己的儲存空間，不寫死在腳本內容裡——這支腳本是公開分享的
  // 模板，每個 fork 部署的後端網址都不一樣，寫死的話換人用就要自己去改程式碼那一行；改成跟
  // COLLECT_SECRET 同一招，第一次執行問一次、之後都記得住，也能透過選單重新設定。沒有預設值：故意
  // 逼第一次使用一定要自己填，不會有人忘記改、資料默默送去別人的後端。
  function getBackendUrl() {
    const saved = GM_getValue("backendUrl", "");
    if (saved) return saved;
    const entered = prompt("第一次設定：請貼上你的後端網址（例如 https://your-app.onrender.com，不要留結尾斜線）");
    const url = entered ? entered.trim().replace(/\/+$/, "") : "";
    if (url) GM_setValue("backendUrl", url);
    return url;
  }
  GM_registerMenuCommand("重新設定後端網址", () => {
    const entered = prompt("輸入新的後端網址：", GM_getValue("backendUrl", ""));
    if (entered) GM_setValue("backendUrl", entered.trim().replace(/\/+$/, ""));
  });

  const BACKEND_URL = getBackendUrl();

  // 密鑰存在 Tampermonkey 自己的儲存空間，不寫在腳本內容裡——這樣腳本才能安全自動更新，
  // 不會被新版覆蓋掉你本機設定的密鑰。第一次執行才會問一次，之後都記得住。
  function getSecret(cb) {
    const saved = GM_getValue("collectSecret", "");
    if (saved) return cb(saved);
    const entered = prompt("第一次設定：請貼上你的 COLLECT_SECRET（跟 .env 裡的一致）");
    if (entered) GM_setValue("collectSecret", entered.trim());
    cb(entered ? entered.trim() : "");
  }
  GM_registerMenuCommand("重新設定 COLLECT_SECRET", () => {
    const entered = prompt("輸入新的 COLLECT_SECRET：", GM_getValue("collectSecret", ""));
    if (entered) GM_setValue("collectSecret", entered.trim());
  });

  // create-element + inline-style 這組動作在 showToast、pickCharacters 裡重複出現超過十次，抽成
  // 一個小工具函式，呼叫端縮成一行。
  function makeEl(tag, cssText, text) {
    const node = document.createElement(tag);
    if (cssText) node.style.cssText = cssText;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function showToast(text) {
    const el = makeEl("div", "position:fixed;top:16px;right:16px;z-index:2147483647;background:#1d9bf0;"
      + "color:#fff;padding:8px 14px;border-radius:6px;font:14px sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.3);", text);
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 1500);
  }

  // 本機限定開關：狀態存在 Tampermonkey 自己的儲存空間，裝置各自獨立、不會跟著腳本更新同步給別人
  // （腳本會分享給別人，同一組 COLLECT_SECRET，但這個開關不會）。選單文字前面用 ✅/⬜ 顯示目前狀態，
  // 每次切換就重新註冊一次選單項目（Tampermonkey 沒有原生的開關 UI 可以用，這是最接近的做法）。
  // 回傳的判斷函式本身掛一個 .toggle 方法，讓下面的快捷鍵可以直接呼叫同一套切換邏輯。
  function registerToggleMenu(label, key) {
    let commandId;
    const isEnabled = () => GM_getValue(key, false);
    const toggle = () => {
      GM_setValue(key, !isEnabled());
      render();
      showToast(`${label}已${isEnabled() ? "開啟 ✅" : "關閉 ⬜"}`);
    };
    const render = () => {
      if (commandId !== undefined) GM_unregisterMenuCommand(commandId);
      commandId = GM_registerMenuCommand(`${isEnabled() ? "✅" : "⬜"} ${label}（僅本機裝置）`, toggle);
    };
    render();
    isEnabled.toggle = toggle;
    return isEnabled;
  }

  const retweetAddEnabled = registerToggleMenu("轉推手動收藏功能", "retweetAddEnabled");
  // X 上按讚時，如果貼文只對到「鳴潮」這個總類別（沒有具體角色），會跳出跟轉推一樣的選角色視窗，
  // 選完按確定才收藏／推播；有對到具體角色的貼文照舊自動收藏。永遠開啟，沒有開關。
  const GAME_CATEGORY = "鳴潮"; // hashtags.json 裡代表遊戲本身、而非某個角色的那個 key
  // announce 開了才會在 submitCollect 送出的請求裡多帶一個 announce 旗標，後端收到才會主動把這則
  // 貼文推播到指定的 Discord 頻道（要後端有設 ANNOUNCE_CHANNEL_ID 才有作用）。
  const announceEnabled = registerToggleMenu("自動推播到 Discord 頻道", "announceEnabled");

  // 快捷鍵：Alt+Q 切轉推手動收藏、Alt+W 切自動推播，不用開選單也能切換。輸入框/可編輯區域裡打字時
  // 不觸發，避免跟打字內容衝突。
  document.addEventListener("keydown", (ev) => {
    if (!ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
    const el = document.activeElement;
    if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
    const key = ev.key.toLowerCase();
    if (key === "q") { ev.preventDefault(); retweetAddEnabled.toggle(); }
    else if (key === "w") { ev.preventDefault(); announceEnabled.toggle(); }
  });

  let hashtagsCache = null; // 角色 → Hashtag 對照表，每次載入頁面拉一次就好

  function loadHashtags(cb) {
    if (hashtagsCache) return cb(hashtagsCache);
    if (!BACKEND_URL) return console.error("[抓圖收藏] 沒有設定後端網址，取消載入（用選單「重新設定後端網址」補上）");
    GM_xmlhttpRequest({
      method: "GET",
      url: BACKEND_URL + "/hashtags",
      onload: (res) => {
        try {
          hashtagsCache = JSON.parse(res.responseText);
          cb(hashtagsCache);
        } catch (e) {
          console.error("[抓圖收藏] 解析 hashtags 失敗", e);
        }
      },
      onerror: (e) => console.error("[抓圖收藏] 連不到後端，backend 有在跑嗎？", e),
    });
  }

  // requireHash: FB 上關鍵字一定要帶 # 才算數（純文字提到角色名字太容易誤觸），跟後端 /collect
  // 的規則保持一致；X/IG 維持原本「文字裡出現就算」。這裡只影響要不要送出前的本地判斷跟 log，真正
  // 擋下來的是後端 /collect 自己重比對一次那關。
  function matchedCharacters(text, tags, requireHash) {
    // 中文輸入法常把 # 自動轉全形「＃」，肉眼看是 hashtag，程式比對卻對不上半形 #，先正規化掉。
    const lower = text.replace(/＃/g, "#").toLowerCase();
    const hit = (list) => list.some((h) => {
      const keyword = requireHash ? "#" + h.replace(/^#/, "") : h;
      return lower.includes(keyword.toLowerCase());
    });
    // 帶了遊戲 tag 時角色名字不帶 # 也算，放寬範圍跟後端 _bare_name_ok 一致。
    const bareOk = (k) => /^[一-鿿]{2,}$/.test(k) || /^[A-Za-z]{4,}$/.test(k);
    const gameHit = !!tags[GAME_CATEGORY] && hit(tags[GAME_CATEGORY]);
    return Object.entries(tags)
      .filter(([name]) => !name.startsWith("_"))
      .filter(([name, list]) => hit(list) || (gameHit && name !== GAME_CATEGORY && list.some((h) => {
        const bare = h.replace(/^#/, "");
        return bareOk(bare) && lower.includes(bare.toLowerCase());
      })))
      .map(([name]) => name);
  }

  function submitCollect(tag, { url, author, text, mediaType, chars }) {
    getSecret((secret) => {
      if (!secret) return console.error(tag + " 沒有設定 COLLECT_SECRET，取消送出");
      const announce = announceEnabled();
      // GM_xmlhttpRequest 是 Tampermonkey 自己背景執行緒送出去的，不會出現在網頁本身的 Network
      // 分頁裡——要確認實際送出的內容（尤其 announce 這個旗標），只能靠這行印在 Console 裡看。
      console.log(tag + " 送出:", { url, author, mediaType, announce });
      GM_xmlhttpRequest({
        method: "POST",
        url: BACKEND_URL + "/collect",
        headers: { "Content-Type": "application/json", "X-Collect-Secret": secret },
        data: JSON.stringify({ url, author, text, type: mediaType, announce }),
        onload: (res) => {
          console.log(tag, chars, res.status, res.responseText);
          try { relayToWebhook(tag, JSON.parse(res.responseText).announce_text); } catch (e) { /* 回應不是 JSON 就沒東西可轉發 */ }
        },
        onerror: (e) => console.error(tag + " 送出失敗", e),
      });
    });
  }

  // 後端回傳 announce_text（只有 announce 開著、且真的新增了才有）時，如果本機設了 Webhook 網址，就
  // 從瀏覽器直接送過去。不讓後端送是因為 Discord 的 Cloudflare 會擋 PythonAnywhere 這類共用 IP 的
  // Webhook 請求；從使用者自己的網路送不受影響。網址等於密鑰，所以跟 COLLECT_SECRET 一樣只存本機。
  // 要發進討論串就在網址結尾加 ?thread_id=<討論串ID>。
  function relayToWebhook(tag, text) {
    const hook = GM_getValue("announceWebhookUrl", "");
    if (!text || !hook) return;
    GM_xmlhttpRequest({
      method: "POST",
      url: hook,
      headers: { "Content-Type": "application/json" },
      data: JSON.stringify({ content: text }),
      onload: (res) => console.log(tag + " Webhook", res.status, res.status === 204 ? "" : res.responseText),
      onerror: (e) => console.error(tag + " Webhook 送出失敗", e),
    });
  }
  GM_registerMenuCommand("設定推播 Webhook 網址（選填）", () => {
    const entered = prompt("貼上 Discord Webhook 網址（要發進討論串就在結尾加 ?thread_id=討論串ID；留空＝清除）：", GM_getValue("announceWebhookUrl", ""));
    if (entered !== null) GM_setValue("announceWebhookUrl", entered.trim());
  });

  // 三個平台都要「從點擊處往上爬找一個包住貼文連結的容器」「一堆候選連結裡挑第一個連續重複出現的當
  // 作者」「在容器裡找文字符合某些詞組的按鈕」——抽出來共用，不必三份幾乎一樣的迴圈。
  function climbForContainer(el, findLink, isBest) {
    let node = el.parentElement;
    let fallback = null;
    for (let i = 0; i < 25 && node; i++, node = node.parentElement) {
      const m = findLink(node);
      if (!m) continue;
      if (isBest(m)) return node;
      if (!fallback) fallback = node; // 記住第一個堪用的當退路，繼續往上找有沒有更好的
    }
    return fallback;
  }

  function firstDuplicateAdjacent(candidates) {
    for (let i = 0; i < candidates.length - 1; i++) {
      if (candidates[i] === candidates[i + 1]) return candidates[i];
    }
    return candidates[0] || null;
  }

  function findButtonByText(container, phrases) {
    for (const el of container.querySelectorAll('[role="button"]')) {
      const t = el.innerText?.trim();
      if (t && phrases.some((p) => t === p || t.includes(p))) return el;
    }
    return null;
  }

  const isInstagram = /(^|\.)instagram\.com$/.test(location.hostname);
  const isFacebook = /(^|\.)facebook\.com$/.test(location.hostname);
  console.log(`[抓圖收藏] v${GM_info.script.version} 已載入`);

  if (isFacebook) {
    // ───────────────────────── Facebook ─────────────────────────
    // ⚠️ 沒有實測過（FB 沒有真人登入帳號可以測），下面的選擇器是憑經驗猜的，很可能要照 IG 當初的
    // 除錯方式（開 Console 看有沒有印出「找不到」的訊息，貼過來調整）重新調整過才會穩定動作。
    // 網址只認得 app.py 那邊也接受的四種形狀（個人/粉專貼文、reel、單張照片、社團貼文），跟後端保持
    // 一致，免得抓到了卻被 /collect 退回。
    // 不只單純的讚——長按/點開表情選單直接點大心、哈等其他反應一樣算數。
    const REACTION_LABELS = ["讚", "Like", "大心", "Love", "哈", "Haha", "哇", "Wow", "難過", "Sad", "怒", "Angry", "關心", "Care"];
    // ponytail: 這份清單只能一個個補，Reels 沉浸式介面找不到貼文連結時 extractAuthor 得掃整個
    // document（見下面 urlMatch 分支），連帶把頁面上其他導覽列連結也掃進來，撞到新的沒列進來的
    // 導覽字（例如「friends」就是這樣被抓成假作者才補上的）幾乎是遲早的事。真要根治要能把作者
    // 搜尋範圍縮小到真正的影片播放器容器，但那要有人能看著真實 DOM 才敢下手，目前只能且戰且走。
    const RESERVED_PATHS = new Set([
      "photo", "photos", "videos", "posts", "reel", "reels", "watch", "groups", "marketplace",
      "gaming", "live", "events", "pages", "people", "hashtag", "help", "settings", "profile.php",
      "permalink.php", "story.php", "stories", "login", "home.php", "messages", "notifications",
      "friends", "menu", "bookmarks", "requests", "explore", "gaming.php", "ads",
    ]);
    const POST_LINK_RE = /^https:\/\/(?:www\.|m\.)?facebook\.com\/(?:([A-Za-z0-9.]{5,50})\/(posts|videos)\/([A-Za-z0-9]+)|reel\/(\d+)|photo\/?\?fbid=(\d+)|groups\/([A-Za-z0-9_.]{1,50})\/(posts|permalink)\/([A-Za-z0-9]+))/;
    // FB 現在很多 Reels/影片貼文的「複製連結」給的是這種不透光短連結，網址本身看不出帳號也看不出
    // 數字 ID，POST_LINK_RE 對不上——只能先記下來，等一下 fetch 它自己的頁面解出真正網址（見
    // resolveShareLink）。
    const SHARE_LINK_RE = /^https:\/\/(?:www\.)?facebook\.com\/share\/[a-z]+\/([A-Za-z0-9_-]+)\/?/;

    // 同一則貼文的縮圖（photo/?fbid=）常常比貼文本身的永久連結（帶帳號的 posts/videos）離讚按鈕更
    // 近，先找到的容器很容易只包到縮圖、包不到貼文標頭——優先選帶帳號的連結（m[1]），因為它同時給得
    // 出作者、也是唯一保證讀得到完整內文的形狀；沒有的話才退而求其次用 reel/photo/group 這些，
    // 都沒有才退到不透光短連結（回傳 {shareUrl}，呼叫端要另外 fetch 解析）。
    function findPostLink(root) {
      let fallback = null, shareUrl = null;
      for (const a of root.querySelectorAll("a[href]")) {
        const m = a.href.match(POST_LINK_RE);
        if (m) {
          if (m[1]) return m;
          if (!fallback) fallback = m;
          continue;
        }
        if (!shareUrl && SHARE_LINK_RE.test(a.href)) shareUrl = a.href;
      }
      return fallback || (shareUrl ? { shareUrl } : null);
    }

    // 跟 IG Reels 讀不到 closed shadow DOM 內文同一招：fetch 短連結自己的頁面，讀 og:url 解出
    // 背後真正的貼文網址，再拿那個網址重新跑一次 POST_LINK_RE。
    function resolveShareLink(shareUrl, cb) {
      fetch(shareUrl, { credentials: "include" })
        .then((r) => r.text())
        .then((html) => cb(html.match(/<meta property="og:url" content="([^"]*)"/)?.[1] || null))
        .catch((e) => {
          console.error("[抓圖收藏][FB] 解析分享短連結失敗", e);
          cb(null);
        });
    }

    function findPostContainer(el) {
      return climbForContainer(el, findPostLink, (m) => !!m[1]); // m[1] = 帶帳號的連結，找到就不用再往上爬
    }

    // 作者的頭像＋姓名連結通常連續出現兩次指向同一個人；跟 IG 用同一招分辨作者跟留言者/推薦帳號。
    // 社團裡的個人連結長得不一樣（/groups/{社團}/user/{id}/，不是平常的 /{帳號}/），兩種都認。
    // Reels 疊加介面裡實測撈到的是 /profile.php?id={數字}（舊式數字 ID 連結，不是好記帳號名），
    // 之前完全沒認得這個形狀，被當成一般 /{帳號}/ 解析成 "profile.php" 這個字串，又剛好在
    // RESERVED_PATHS 裡，整個候選人就直接被濾掉——查不到帳號的根源在這裡，不是重複判斷失靈。
    function extractAuthor(container) {
      const candidates = [...container.querySelectorAll('a[href^="/"], a[href^="https://www.facebook.com/"]')]
        .map((a) => a.getAttribute("href")?.match(/^(?:https:\/\/(?:www\.)?facebook\.com)?\/(?:groups\/[A-Za-z0-9_.]{1,50}\/user\/([A-Za-z0-9.]{1,50})|profile\.php\?id=(\d+)|([A-Za-z0-9.]{5,50}))(?:\/|\?|&|$)/))
        .filter((m) => m && !RESERVED_PATHS.has((m[1] || m[3] || "").toLowerCase()))
        .map((m) => m[1] || m[2] || m[3]);
      return firstDuplicateAdjacent(candidates);
    }

    // 一開始學 IG 用「抓貼文自己網址的 og:description」讀內文，結果 FB 的 /photo/?fbid= 這種
    // 縮圖檢視頁的 og:description 根本不是完整貼文內文（是空的）——FB 的內文其實好好地顯示在畫面
    // 上（不像 IG Reels 那樣藏在讀不到的 shadow DOM 裡），直接讀 DOM 比較準也不用等網路。長內文會
    // 被截斷成「...查看更多」，跟 X 的「顯示原文」是同一招：先點開再讀。
    const SEE_MORE_PHRASES = ["查看更多", "顯示更多", "See more", "もっと見る", "더 보기"];

    function readCaption(container, cb) {
      // container 在 Reels 沉浸式介面（見下面 urlMatch 分支）是整個 document——document 本身
      // 沒有 innerText 屬性（只有 Element 才有），一定讀出 undefined，跟是不是 Reels、內文藏在
      // 哪都無關，是這裡選錯要讀的物件。實測 fetch 該網址讀 og:description 這招對 FB 行不通
      // （FB 的 reel 頁面根本沒吐這個 meta 標籤，試過了），內文改讀 document.body.innerText 才
      // 抓得到，DOM 讀取本身沒問題。
      const root = container === document ? document.body : container;
      const seeMoreBtn = findButtonByText(container, SEE_MORE_PHRASES);
      if (!seeMoreBtn) return cb(root.innerText || "");
      seeMoreBtn.click();
      setTimeout(() => cb(root.innerText || ""), 300);
    }

    function handleMatch(m, container) {
      let url, author;
      if (m[1]) {
        url = `https://www.facebook.com/${m[1]}/${m[2]}/${m[3]}`;
        author = m[1];
      } else if (m[4]) {
        url = `https://www.facebook.com/reel/${m[4]}`;
        author = extractAuthor(container);
      } else if (m[5]) {
        url = `https://www.facebook.com/photo/?fbid=${m[5]}`;
        author = extractAuthor(container);
      } else {
        url = `https://www.facebook.com/groups/${m[6]}/${m[7]}/${m[8]}`;
        author = extractAuthor(container);
      }
      if (!author) return console.log("[抓圖收藏][FB] 抓不到帳號，略過（選擇器可能要調整）");

      const mediaType = /\/(?:reel|videos)\//.test(url) || container.querySelector("video") ? "video" : "photo";
      readCaption(container, (text) => {
        console.log("[抓圖收藏][FB] 偵測到讚", { url, author, mediaType, textPreview: text.slice(0, 30) });
        loadHashtags((tags) => {
          const chars = matchedCharacters(text, tags, true); // FB 一定要帶 # 才算數
          if (chars.length === 0) return console.log("[抓圖收藏][FB] 沒對到任何角色關鍵字（要帶 #），略過", text);
          submitCollect("[抓圖收藏][FB]", { url, author, text, mediaType, chars });
        });
      });
    }

    document.addEventListener(
      "click",
      (ev) => {
        const svg = ev.target.closest("svg[aria-label]");
        const btn = ev.target.closest('[role="button"][aria-label]');
        const label = svg?.getAttribute("aria-label") || btn?.getAttribute("aria-label");
        if (!label) return;
        // 除錯用：先看看點到的東西 aria-label 到底是什麼字——REACTION_LABELS 這個猜測清單如果跟
        // FB 實際用的字不一樣，選對真正的反應按鈕之前這行印出來的內容就是唯一的線索。
        if (!REACTION_LABELS.includes(label)) return console.log("[抓圖收藏][FB] 點到帶 aria-label 的東西但不是讚/表情反應，略過：", label);

        // Reels 直式滑動介面跟 IG Reels 一樣：滑到哪一部影片，網址列本身就會跟著換成那部影片的
        // 永久連結（pushState，不整頁刷新）——這種情況下網址列比爬 DOM 準，reel 的數字 ID 又沒有
        // IG shortcode 那種要另外過濾頁尾連結的問題，符合規則就直接信任。
        const urlMatch = location.href.match(POST_LINK_RE);
        const container = urlMatch ? document : findPostContainer(ev.target);
        const m = container && (urlMatch || findPostLink(container));
        if (!m) return console.log("[抓圖收藏][FB] 找不到貼文連結，略過（選擇器可能要調整，也可能是按到留言的讚）");

        if (m.shareUrl) {
          return resolveShareLink(m.shareUrl, (resolvedUrl) => {
            const rm = resolvedUrl && resolvedUrl.match(POST_LINK_RE);
            if (!rm) return console.log("[抓圖收藏][FB] 分享短連結解析失敗或解出來的網址仍不符規則，略過", m.shareUrl, resolvedUrl);
            handleMatch(rm, container);
          });
        }
        handleMatch(m, container);
      },
      true
    );
  } else if (!isInstagram) {
    // ───────────────────────── X / Twitter ─────────────────────────
    // 2026-12 X 改版拿掉了所有 data-testid（article、讚/轉推按鈕、tweetText 全都沒了），按鈕改成
    // <use href="#icon-heart|#icon-repost"> 圖示 + aria-pressed 表示狀態。新舊兩種選擇器都留著，
    // 以防 X 對部分帳號還在推舊版。
    const OLD_LIKE = '[data-testid="like"]';
    // 新版愛心：未按讚是 <use href="#icon-heart">，已按讚換成 <svg data-icon="icon-heart…">。
    const HEART = 'button:has(use[href^="#icon-heart"], svg[data-icon^="icon-heart"])';
    // 新版按鈕在 pointerdown 當下就切成 aria-pressed="true"，等 click 觸發時已經看不出按之前的狀態——
    // 只能在 pointerdown 記住「這次是從未按讚狀態按下去的」，click 時再拿來判斷是按讚還是取消讚。
    let heartDown = { at: 0, wasUnliked: false };
    document.addEventListener("pointerdown", (ev) => {
      const btn = ev.target.closest(HEART);
      if (btn) heartDown = { at: Date.now(), wasUnliked: btn.getAttribute("aria-pressed") !== "true" };
    }, true);
    const OLD_REPOST = '[data-testid="retweet"]';
    const NEW_REPOST = 'button:has(use[href="#icon-repost"])';

    function detectMediaType(article) {
      if (article.querySelector('[data-testid="videoPlayer"], video, img[src*="video_thumb"]')) return "video";
      if (article.querySelector('[data-testid="tweetPhoto"], img[src*="pbs.twimg.com/media"]')) return "photo";
      return null;
    }

    function extractTweetLink(article) {
      // 新版時間戳連結裡已經沒有 <time>，改抓第一個「/帳號/status/數字」結尾的連結（不含 /photo/1 這種）。
      for (const a of article.querySelectorAll('a[href*="/status/"]')) {
        const m = (a.getAttribute("href") || "").match(/^(?:https:\/\/(?:x|twitter)\.com)?\/([^/]+)\/status\/(\d+)$/);
        if (m) return { url: `https://x.com/${m[1]}/status/${m[2]}`, author: m[1] };
      }
      return null;
    }

    function tweetTextOf(article) {
      const body = (article.querySelector('[data-testid="tweetText"]') || article.querySelector("div[lang]"))?.innerText || "";
      // 改版後 div[lang] 可能抓到別塊、或顯示的是翻譯——hashtag 連結的 href 永遠是原文，一起補上
      const tags = [...article.querySelectorAll('a[href*="/hashtag/"]')].map((a) => {
        try { return "#" + decodeURIComponent(a.getAttribute("href").split("/hashtag/")[1].split("?")[0]); } catch { return ""; }
      });
      return [body, ...tags].join(" ");
    }

    // 自動翻譯時畫面顯示譯文、hashtag 比對不到——先切回原文抓字，比完再切回翻譯顯示。
    const SHOW_ORIGINAL_PHRASES = ["顯示原文", "显示原文", "Show original", "元のツイートを表示", "번역 전 표시", "원문 보기"];
    const SHOW_TRANSLATION_PHRASES = ["顯示翻譯", "显示翻译", "Show translation", "翻訳を表示", "번역 보기"];

    function readOriginalText(article, cb) {
      const showOriginalBtn = findButtonByText(article, SHOW_ORIGINAL_PHRASES);
      if (!showOriginalBtn) return cb(tweetTextOf(article));
      showOriginalBtn.click();
      setTimeout(() => {
        const text = tweetTextOf(article);
        findButtonByText(article, SHOW_TRANSLATION_PHRASES)?.click();
        cb(text);
      }, 500);
    }

    // 手動收藏：轉推當成「我確定要收藏這個」的手動觸發，跟讚那條自動判斷 hashtag 的路徑各自獨立、
    // 互不影響——貼文沒下 hashtag 或關鍵字沒登記過也能收，直接自己指定要進哪個角色的收藏。
    // 借用 /collect 既有的 hashtag 比對機制：把 text 組成每個角色「#第一個關鍵字」串起來一次送出
    // 去，後端自然就會各自比對成功、一次存進所有指定角色，不用另外開一支後端 API、也不用送好幾次。
    let pendingRetweetArticle = null;

    // 選角色用的小視窗：輸入時即時打後端 /autocomplete（跟 Discord /抓圖 用同一套 autocomplete_matches
    // 同音字比對，不用在前端另外重刻一份拼音邏輯），選到的角色變成標籤，可以一次選多個再一起送出。
    function fetchAutocomplete(query, cb) {
      if (!query) return cb([]);
      GM_xmlhttpRequest({
        method: "GET",
        url: BACKEND_URL + "/autocomplete?q=" + encodeURIComponent(query),
        onload: (res) => { try { cb(JSON.parse(res.responseText)); } catch (e) { cb([]); } },
        onerror: () => cb([]),
      });
    }

    function pickCharacters(tags, cb, titleText = "轉推收藏——選角色（可選多個，支援同音字）") {
      const overlay = makeEl("div", "position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.5);"
        + "display:flex;align-items:center;justify-content:center;font:14px sans-serif;");

      const box = makeEl("div", "background:#15202b;color:#fff;padding:16px;border-radius:10px;width:320px;"
        + "box-shadow:0 4px 20px rgba(0,0,0,.4);");
      const title = makeEl("div", "margin-bottom:8px;font-weight:bold;", titleText);

      const chipRow = makeEl("div", "display:flex;flex-wrap:wrap;gap:4px;margin-bottom:6px;min-height:24px;");

      const input = document.createElement("input"); // 需要 .placeholder，不走 makeEl
      input.placeholder = "輸入角色名";
      input.style.cssText = "width:100%;box-sizing:border-box;padding:6px;border-radius:6px;"
        + "border:1px solid #38444d;background:#192734;color:#fff;outline:none;";

      const list = makeEl("div", "max-height:160px;overflow-y:auto;margin-top:4px;");

      const BTN_STYLE = "padding:6px 14px;border-radius:16px;border:none;cursor:pointer;font:14px sans-serif;color:#fff;";
      const btnRow = makeEl("div", "display:flex;justify-content:flex-end;gap:8px;margin-top:10px;");
      const cancelBtn = makeEl("button", BTN_STYLE + "background:#38444d;", "取消");
      const okBtn = makeEl("button", BTN_STYLE + "background:#1d9bf0;", "確定");
      btnRow.append(cancelBtn, okBtn);

      box.append(title, chipRow, input, list, btnRow);
      overlay.append(box);
      document.body.append(overlay);
      // 這個視窗是在轉推確認選單關閉後的同一個 click 事件裡跳出來的，X 自己的 SPA 常常會在事件處理
      // 完之後才把焦點搶回去自己的畫面——同一輪呼叫的 focus() 會被蓋掉，delay 一下讓 X 先搶完再輪到我們。
      setTimeout(() => input.focus(), 50);

      const picked = [];
      let currentMatches = [];
      let highlightIndex = -1;

      function renderChips() {
        chipRow.innerHTML = "";
        picked.forEach((name) => {
          const chip = makeEl("span", "background:#1d9bf0;color:#fff;padding:2px 8px;border-radius:12px;cursor:pointer;", name + " ✕");
          chip.onclick = () => { picked.splice(picked.indexOf(name), 1); renderChips(); };
          chipRow.appendChild(chip);
        });
      }

      function renderList() {
        list.innerHTML = "";
        currentMatches.forEach((name, i) => {
          const item = makeEl("div", "padding:6px 8px;border-radius:6px;cursor:pointer;" + (i === highlightIndex ? "background:#1d9bf0;" : ""), name);
          item.onclick = () => selectMatch(name);
          list.appendChild(item);
        });
      }

      function selectMatch(name) {
        if (!picked.includes(name)) picked.push(name);
        renderChips();
        input.value = "";
        currentMatches = [];
        highlightIndex = -1;
        renderList();
        input.focus();
      }

      let debounceTimer;
      input.addEventListener("input", () => {
        clearTimeout(debounceTimer);
        const q = input.value.trim();
        if (!q) { currentMatches = []; highlightIndex = -1; return renderList(); }
        debounceTimer = setTimeout(() => {
          fetchAutocomplete(q, (matches) => {
            currentMatches = matches;
            highlightIndex = matches.length ? 0 : -1;
            renderList();
          });
        }, 150);
      });

      input.addEventListener("keydown", (ev) => {
        if (ev.key === "ArrowDown") { ev.preventDefault(); highlightIndex = Math.min(highlightIndex + 1, currentMatches.length - 1); renderList(); }
        else if (ev.key === "ArrowUp") { ev.preventDefault(); highlightIndex = Math.max(highlightIndex - 1, 0); renderList(); }
        else if (ev.key === "Enter") {
          ev.preventDefault();
          if (highlightIndex >= 0 && currentMatches[highlightIndex]) selectMatch(currentMatches[highlightIndex]);
          else if (tags[input.value.trim()]) selectMatch(input.value.trim()); // 網路慢/沒跳出清單時的退路：打完整正確名字直接按 Enter 也算
          else if (!input.value.trim() && picked.length) { cleanup(); cb(picked); } // 輸入框是空的、已經選了至少一個角色，Enter 就當按確定，不用再點滑鼠
        } else if (ev.key === "Escape") { ev.preventDefault(); cleanup(); cb(null); }
      });

      function cleanup() { overlay.remove(); }
      cancelBtn.onclick = () => { cleanup(); cb(null); };
      okBtn.onclick = () => { cleanup(); cb(picked); };
    }

    function promptManualAdd(article, tags) {
      const mediaType = detectMediaType(article);
      if (!mediaType) return alert("這則貼文沒偵測到圖片或影片，無法加入收藏。");

      const link = extractTweetLink(article);
      if (!link) return alert("抓不到這則貼文的連結，無法加入收藏（選擇器可能要調整）。");

      pickCharacters(tags, (names) => {
        if (!names || !names.length) return;
        const text = names.map((name) => `#${tags[name][0].replace(/^#/, "")}`).join(" ");
        submitCollect("[抓圖收藏][轉推]", { url: link.url, author: link.author, text, mediaType, chars: names });
      });
    }

    document.addEventListener(
      "click",
      (ev) => {
        if (retweetAddEnabled()) {
          const retweetBtn = ev.target.closest(`${OLD_REPOST}, ${NEW_REPOST}`);
          if (retweetBtn) {
            const article = retweetBtn.closest("article");
            pendingRetweetArticle = article;
            console.log("[抓圖收藏] 偵測到轉推按鈕，等確認轉推…");
            // 新版的確認選單結構未知（沒有 testid 可認），改成不看選單、直接盯這則貼文的轉推按鈕：
            // 變成 aria-pressed="true" 就代表真的轉推成功了。15 秒內沒變就當作取消。
            if (article && retweetBtn.matches(NEW_REPOST) && retweetBtn.getAttribute("aria-pressed") !== "true") {
              let tries = 0;
              const timer = setInterval(() => {
                const btn = article.isConnected && article.querySelector(NEW_REPOST);
                if (btn && btn.getAttribute("aria-pressed") === "true" && pendingRetweetArticle === article) {
                  clearInterval(timer);
                  pendingRetweetArticle = null;
                  loadHashtags((tags) => promptManualAdd(article, tags));
                } else if (++tries > 50 || !article.isConnected) {
                  clearInterval(timer);
                }
              }, 300);
            }
            return;
          }
          const retweetConfirmBtn = ev.target.closest('[data-testid="retweetConfirm"]'); // 舊版確認選單
          if (retweetConfirmBtn) {
            const retweetArticle = pendingRetweetArticle;
            pendingRetweetArticle = null;
            if (!retweetArticle) return console.log("[抓圖收藏] 確認轉推了，但找不到是哪一則貼文（選擇器可能要調整）");
            return loadHashtags((tags) => promptManualAdd(retweetArticle, tags));
          }
        }

        let likeBtn = ev.target.closest(OLD_LIKE); // 舊版：未按讚狀態的按鈕
        if (!likeBtn) {
          likeBtn = ev.target.closest(HEART);
          if (!likeBtn) return;
          const recent = Date.now() - heartDown.at < 2000;
          const wasUnliked = recent ? heartDown.wasUnliked : likeBtn.getAttribute("aria-pressed") !== "true";
          if (!wasUnliked) return console.log("[抓圖收藏] 這次是取消讚，略過");
        }
        const article = likeBtn.closest("article");
        if (!article) return console.log("[抓圖收藏] 按了讚但找不到貼文外框（選擇器可能要調整）");

        const mediaType = detectMediaType(article);
        if (!mediaType) return console.log("[抓圖收藏] 這則沒有圖片或影片，略過");

        const link = extractTweetLink(article);
        if (!link) return console.log("[抓圖收藏] 抓不到貼文連結，略過（選擇器可能要調整）");

        readOriginalText(article, (text) => {
          loadHashtags((tags) => {
            const chars = matchedCharacters(text, tags);
            if (chars.length === 0) return console.log("[抓圖收藏] 沒對到任何角色關鍵字，略過", text);

            // 只對到遊戲本身的總類別（#鳴潮／#鸣潮／#명조／WutheringWaves…都歸在這一個 key 底下）、
            // 沒有任何具體角色——代表貼文有標遊戲但沒標角色，跳出選角色視窗讓人補。確定才收藏，
            // 取消／Esc 就整則略過（不會退回只存進「鳴潮」）。有對到具體角色就照舊自動收藏。
            if (chars.length === 1 && chars[0] === GAME_CATEGORY) {
              return pickCharacters(tags, (names) => {
                if (!names || !names.length) return console.log("[抓圖收藏] 取消選角色，略過");
                // 原文字留著（鳴潮那邊照樣對得到），再接上選的角色關鍵字，後端一次比對全部。
                const picked = names.map((name) => `#${tags[name][0].replace(/^#/, "")}`).join(" ");
                submitCollect("[抓圖收藏][按讚補角色]", {
                  url: link.url, author: link.author, text: text + " " + picked, mediaType, chars: [...chars, ...names],
                });
              }, "只有 #鳴潮——選具體角色（確定後才收藏，可選多個）");
            }
            submitCollect("[抓圖收藏]", { url: link.url, author: link.author, text, mediaType, chars });
          });
        });
      },
      true
    );
  } else {
    // ───────────────────────── Instagram ─────────────────────────
    // IG 沒有穩定的 data-testid，靠網址規律（/p/、/reel/、/reels/、/帳號名/代碼/）找貼文，比綁 class 名穩。
    const LIKE_LABELS = ["讚", "Like", "like"];
    const RESERVED_PATHS = new Set(["p", "reel", "reels", "explore", "accounts", "stories", "direct", "tv", "about", "developer", ""]);
    const POST_LINK_RE = /^https:\/\/(?:www\.)?instagram\.com\/(?:(p|reel|reels)\/([A-Za-z0-9_-]+)|([A-Za-z0-9_.]{1,30})\/([A-Za-z0-9_-]{5,30}))\/?(?:\?.*)?$/;

    const looksLikeShortcode = (s) => /[0-9A-Z]/.test(s); // 真代碼幾乎必有大寫/數字；純小寫是頁尾導覽連結

    function isValidPostMatch(m) {
      if (!m) return false;
      return !!(m[1] || (looksLikeShortcode(m[4]) && !RESERVED_PATHS.has(m[3].toLowerCase())));
    }

    function findPostLink(root) {
      for (const a of root.querySelectorAll("a[href]")) {
        const m = a.href.match(POST_LINK_RE);
        if (isValidPostMatch(m)) return m;
      }
      return null;
    }

    function findPostContainer(el) {
      return climbForContainer(el, findPostLink, () => true); // findPostLink 自己已經篩過有效連結，找到就算數
    }

    // 作者的頭像＋帳號名連結會連續出現兩次指向同一網址；留言者/推薦帳號通常只出現一次，藉此分辨。
    function extractAuthor(container) {
      const candidates = [...container.querySelectorAll('a[href^="/"]')]
        .map((a) => a.getAttribute("href")?.match(/^\/([A-Za-z0-9_.]{1,30})(?:\/|$)/))
        .filter((m) => m && !RESERVED_PATHS.has(m[1].toLowerCase()))
        .map((m) => m[1]);
      return firstDuplicateAdjacent(candidates);
    }

    // Reels 滑動瀏覽時內文疊在影片上、藏在讀不到的 closed Shadow DOM 裡，<video> 標籤也一樣摸不到、
    // 用 DOM 判斷型態還可能誤抓到畫面上其他不相干的影片——改打貼文自己的網址，讀伺服器 HTML：
    // og:description 給內文+hashtag，og:url 的路徑（/p/ 還是 /reel/）給真正的媒體型態，都不受畫面影響。
    function fetchPostInfo(url, cb) {
      fetch(url, { credentials: "include" })
        .then((r) => r.text())
        .then((html) => {
          const descM = html.match(/<meta property="og:description" content="([^"]*)"/);
          const urlM = html.match(/<meta property="og:url" content="([^"]*)"/);
          const ta = document.createElement("textarea");
          ta.innerHTML = descM ? descM[1] : "";
          cb({ text: ta.value, mediaType: /\/reel\//.test(urlM?.[1] || "") ? "video" : "photo" });
        })
        .catch((e) => {
          console.error("[抓圖收藏][IG] 抓貼文資訊失敗", e);
          cb({ text: "", mediaType: "photo" });
        });
    }

    document.addEventListener(
      "click",
      (ev) => {
        const svg = ev.target.closest("svg[aria-label]");
        if (!svg || !LIKE_LABELS.includes(svg.getAttribute("aria-label"))) return;

        // 網址列本身就是貼文連結時直接信任它，比爬 DOM 準，也不會爬過頭誤抓頁尾連結。
        const urlMatch = location.href.match(POST_LINK_RE);
        const onPostPage = isValidPostMatch(urlMatch) ? urlMatch : null;
        const container = onPostPage ? document : findPostContainer(svg);
        const m = container && (onPostPage || findPostLink(container));
        if (!m) return console.log("[抓圖收藏][IG] 找不到貼文連結，略過（選擇器可能要調整）");

        let url, author;
        if (m[1]) {
          const type = m[1] === "reels" ? "reel" : m[1]; // 統一存單數，跟後端格式一致，兩種網址其實通用
          url = `https://www.instagram.com/${type}/${m[2]}/`;
          author = extractAuthor(container);
        } else {
          url = `https://www.instagram.com/p/${m[4]}/`;
          author = m[3];
        }
        if (!author) return console.log("[抓圖收藏][IG] 抓不到帳號，略過（選擇器可能要調整）");

        fetchPostInfo(url, ({ text, mediaType }) => {
          console.log("[抓圖收藏][IG] 偵測到讚", { url, author, mediaType, textPreview: text.slice(0, 30) });
          loadHashtags((tags) => {
            const chars = matchedCharacters(text, tags);
            if (chars.length === 0) return console.log("[抓圖收藏][IG] 沒對到任何角色關鍵字，略過", text);
            submitCollect("[抓圖收藏][IG]", { url, author, text, mediaType, chars });
          });
        });
      },
      true
    );
  }
})();
