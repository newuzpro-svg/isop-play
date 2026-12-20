const { Bot, Keyboard, InlineKeyboard } = require('grammy');
const { getMovies, searchMovies } = require('./scraper');

const BTN_NEW = '🎬 Yangi kinolar';
const BTN_OPEN_APP = '📱 Kinoteatrni ochish';
const BTN_FILMS = '🔥 Filmlar';
const BTN_SERIES = '📺 Seriallar';
const BTN_CARTOONS = '🎨 Multfilmlar';
const BTN_ANIME = '⛩ Anime';
const BTN_TOP = '⭐ Top kinolar';
const BTN_SEARCH = '🔍 Qidirish';
const BTN_HELP = 'ℹ️ Yordam';

const APP_VERSION = '4';

function isValidHttpsUrl(url) {
  return typeof url === 'string' && /^https:\/\/[a-z0-9.-]+/i.test(url) && !url.includes('YOUR_HTTPS_URL');
}

function buildWebAppUrl(baseUrl, params = {}) {
  const u = new URL(baseUrl);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') {
      u.searchParams.set(k, String(v));
    }
  }
  return u.toString();
}

function createBottomKeyboard(webappUrl) {
  const kb = new Keyboard();
  if (isValidHttpsUrl(webappUrl)) {
    kb.webApp(BTN_OPEN_APP, buildWebAppUrl(webappUrl, { cat: 'new', v: APP_VERSION })).row();
  }
  kb.text(BTN_NEW).text(BTN_FILMS).row();
  kb.text(BTN_SERIES).text(BTN_CARTOONS).row();
  kb.text(BTN_ANIME).text(BTN_TOP).row();
  kb.text(BTN_SEARCH).text(BTN_HELP);
  return kb.resized().persistent();
}

function clampCallbackQuery(str, maxBytes = 46) {
  let out = String(str || '').replace(/:/g, ' ').trim();
  while (out.length > 0 && Buffer.byteLength(out, 'utf8') > maxBytes) {
    out = out.slice(0, -1);
  }
  return out;
}

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function sendMovieCards(ctx, items, webappUrl, headerText, pagination = null) {
  if (!items || items.length === 0) {
    return ctx.reply('😔 Afsuski, hech narsa topilmadi. Boshqa so‘z bilan qidirib ko‘ring.');
  }

  if (headerText) {
    await ctx.reply(headerText, { parse_mode: 'HTML' });
  }

  const slice = items.slice(0, 5);
  for (const movie of slice) {
    const ratingTxt = movie.rating ? ` • ⭐ ${escapeHtml(movie.rating)}` : '';
    const caption =
      `<b>${escapeHtml(movie.title)}</b>\n` +
      `📌 ${escapeHtml(movie.type)}${ratingTxt}` +
      (movie.misc ? `\n${escapeHtml(movie.misc)}` : '');

    const inline = new InlineKeyboard();
    if (isValidHttpsUrl(webappUrl)) {
      const watchUrl = buildWebAppUrl(webappUrl, { movie: movie.url, v: APP_VERSION });
      inline.webApp('▶️ Playerda ko‘rish', watchUrl);
    }

    try {
      if (movie.poster) {
        await ctx.replyWithPhoto(movie.poster, {
          caption,
          parse_mode: 'HTML',
          reply_markup: inline,
        });
      } else {
        await ctx.reply(caption, {
          parse_mode: 'HTML',
          reply_markup: inline,
        });
      }
    } catch {
      await ctx.reply(caption, {
        parse_mode: 'HTML',
        reply_markup: inline,
      });
    }
  }

  const navKb = new InlineKeyboard();
  if (pagination) {
    const { kind, key, page, hasNext } = pagination;
    if (page > 1) {
      navKb.text('⬅️ Oldingi', `${kind}:${key}:${page - 1}`);
    }
    if (hasNext) {
      navKb.text('Keyingi ➡️', `${kind}:${key}:${page + 1}`);
    }
    navKb.row();
  }
  if (isValidHttpsUrl(webappUrl)) {
    const catParam = pagination?.kind === 'page' ? pagination.key : 'new';
    navKb.webApp(
      '📂 Barchasini ilovada ko‘rish',
      buildWebAppUrl(webappUrl, { cat: catParam, v: APP_VERSION })
    );
  }
  if (navKb.inline_keyboard.length > 0) {
    const label = pagination ? `📄 ${pagination.page}-bet` : 'Barcha kinolarni ko‘rish:';
    await ctx.reply(label, { reply_markup: navKb });
  }
}

async function handleCategory(ctx, category, label, webappUrl, page = 1) {
  await ctx.replyWithChatAction('typing');
  try {
    const data = await getMovies({ category, page });
    await sendMovieCards(ctx, data.items, webappUrl, `${label} (${page}-bet):`, {
      kind: 'page',
      key: category,
      page,
      hasNext: Boolean(data.hasNext),
    });
  } catch (e) {
    await ctx.reply(`❌ Xatolik yuz berdi: ${e.message}`);
  }
}

function startBot({ token, webappUrl }) {
  if (!token || token.includes('YOUR_TELEGRAM_BOT_TOKEN')) {
    console.log('[bot] BOT_TOKEN not set in .env — running WebApp/API server only.');
    return null;
  }

  const bot = new Bot(token);
  const bottomKb = createBottomKeyboard(webappUrl);

  bot.api
    .setMyCommands([
      { command: 'start', description: 'Botni ishga tushirish va menyuni ochish' },
      { command: 'new', description: 'Yangi kinolar' },
      { command: 'films', description: 'Filmlar' },
      { command: 'series', description: 'Seriallar' },
      { command: 'top', description: 'Top kinolar' },
      { command: 'help', description: 'Yordam' },
    ])
    .catch((err) => console.warn('[bot] setMyCommands failed:', err.message));

  if (isValidHttpsUrl(webappUrl)) {
    bot.api
      .setChatMenuButton({
        menu_button: {
          type: 'web_app',
          text: '🎬 Kinolar',
          web_app: { url: buildWebAppUrl(webappUrl, { cat: 'new', v: APP_VERSION }) },
        },
      })
      .then(() => console.log('[bot] Chat Menu Button configured ->', webappUrl))
      .catch((err) => console.warn('[bot] setChatMenuButton failed:', err.message));
  } else {
    console.warn('[bot] WEBAPP_URL is not a valid HTTPS URL yet; WebApp buttons will be disabled until set.');
  }

  bot.command('start', async (ctx) => {
    await ctx.reply('🎬 Kino tanlang yoki nomini yozing:', {
      reply_markup: bottomKb,
      link_preview_options: { is_disabled: true },
    });
  });

  bot.command('new', (ctx) => handleCategory(ctx, 'new', '🆕 <b>Eng yangi kinolar</b>', webappUrl, 1));
  bot.command('films', (ctx) => handleCategory(ctx, 'filmy', '🔥 <b>Filmlar</b>', webappUrl, 1));
  bot.command('series', (ctx) => handleCategory(ctx, 'serialy', '📺 <b>Seriallar</b>', webappUrl, 1));
  bot.command('top', (ctx) => handleCategory(ctx, 'top', '⭐ <b>Top kinolar</b>', webappUrl, 1));

  bot.command('help', async (ctx) => {
    const text =
      `ℹ️ <b>Qanday foydalaniladi?</b>\n\n` +
      `1️⃣ Pastdagi <b>${BTN_OPEN_APP}</b> tugmasini (yoki chatning pastki chap burchagidagi <b>🎬 Kinolar</b> tugmasini) bosing.\n` +
      `2️⃣ Yoki istalgan kino nomini chatga yozing — men topib beraman.\n` +
      `3️⃣ Ilova ichida kategoriya, janr, yil va reyting bo‘yicha filtrlar hamda keyingi betga o‘tish mavjud.`;
    await ctx.reply(text, { parse_mode: 'HTML', reply_markup: bottomKb });
  });

  // Handle bottom keyboard buttons
  bot.hears(BTN_NEW, (ctx) => handleCategory(ctx, 'new', '🆕 <b>Eng yangi kinolar</b>', webappUrl, 1));
  bot.hears(BTN_FILMS, (ctx) => handleCategory(ctx, 'filmy', '🔥 <b>Filmlar</b>', webappUrl, 1));
  bot.hears(BTN_SERIES, (ctx) => handleCategory(ctx, 'serialy', '📺 <b>Seriallar</b>', webappUrl, 1));
  bot.hears(BTN_CARTOONS, (ctx) => handleCategory(ctx, 'multfilmy', '🎨 <b>Multfilmlar</b>', webappUrl, 1));
  bot.hears(BTN_ANIME, (ctx) => handleCategory(ctx, 'anime', '⛩ <b>Anime</b>', webappUrl, 1));
  bot.hears(BTN_TOP, (ctx) => handleCategory(ctx, 'top', '⭐ <b>Top kinolar</b>', webappUrl, 1));

  bot.hears(BTN_SEARCH, async (ctx) => {
    await ctx.reply(
      '🔍 Qidirish uchun kino yoki serial nomini shunchaki shu yerga yozing.\nMasalan: <code>Интерстеллар</code> yoki <code>Avatar</code>',
      { parse_mode: 'HTML', reply_markup: bottomKb }
    );
  });

  bot.hears(BTN_HELP, async (ctx) => {
    await ctx.reply(
      'Pastdagi menyudan bo‘lim tanlang yoki kino nomini yozing. Ilova ichida barcha janr, yil, reyting filtrlari va betlar bor.',
      { reply_markup: bottomKb }
    );
  });

  // Inline pagination callbacks: page:<category>:<page> and spage:<page>:<query>
  bot.callbackQuery(/^page:([a-z]+):(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const cat = ctx.match[1];
    const page = Math.max(1, parseInt(ctx.match[2], 10) || 1);
    const labels = {
      new: '🆕 <b>Eng yangi kinolar</b>',
      filmy: '🔥 <b>Filmlar</b>',
      serialy: '📺 <b>Seriallar</b>',
      multfilmy: '🎨 <b>Multfilmlar</b>',
      anime: '⛩ <b>Anime</b>',
      top: '⭐ <b>Top kinolar</b>',
    };
    await handleCategory(ctx, cat, labels[cat] || '🎬 <b>Kinolar</b>', webappUrl, page);
  });

  bot.callbackQuery(/^spage_q:(.+):(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const query = ctx.match[1].trim();
    const page = Math.max(1, parseInt(ctx.match[2], 10) || 1);
    try {
      const data = await searchMovies(query, page);
      await sendMovieCards(
        ctx,
        data.items,
        webappUrl,
        `🔍 <b>"${escapeHtml(query)}"</b> (${page}-bet):`,
        data.hasNext || page > 1
          ? { kind: 'spage_q', key: clampCallbackQuery(query), page, hasNext: Boolean(data.hasNext) }
          : null
      );
    } catch (e) {
      await ctx.reply(`❌ Qidiruvda xatolik: ${e.message}`);
    }
  });

  // Plain text => global + local movie search
  bot.on('message:text', async (ctx) => {
    const query = ctx.message.text.trim();
    if (!query || query.startsWith('/')) return;

    await ctx.replyWithChatAction('typing');
    try {
      const data = await searchMovies(query, 1);
      await sendMovieCards(
        ctx,
        data.items,
        webappUrl,
        `🔍 <b>"${escapeHtml(query)}"</b> bo‘yicha natijalar:`,
        data.items.length >= 5 && data.hasNext
          ? {
              kind: 'spage_q',
              key: clampCallbackQuery(query),
              page: 1,
              hasNext: true,
            }
          : null
      );
    } catch (e) {
      await ctx.reply(`❌ Qidiruvda xatolik: ${e.message}`);
    }
  });

  bot.catch((err) => {
    console.error('[bot] Error:', err.message);
  });

  bot.start({
    onStart: (botInfo) => {
      console.log(`[bot] Started as @${botInfo.username}`);
    },
  });

  return bot;
}

module.exports = { startBot };
