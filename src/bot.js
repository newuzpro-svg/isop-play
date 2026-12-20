const { Bot, Keyboard, InlineKeyboard } = require('grammy');
const { getMovies, searchMovies } = require('./scraper');

const BTN_NEW = '🎬 Yangi kinolar';
const BTN_OPEN_APP = '📱 Kinoteatrni ochish';
const BTN_FILMS = '🔥 Filmlar';
const BTN_SERIES = '📺 Seriallar';
const BTN_CARTOONS = '🎨 Multfilmlar';
const BTN_SEARCH = '🔍 Qidirish';
const BTN_HELP = 'ℹ️ Yordam';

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
    kb.webApp(BTN_OPEN_APP, buildWebAppUrl(webappUrl, { cat: 'new' })).row();
  }
  kb.text(BTN_NEW).text(BTN_FILMS).row();
  kb.text(BTN_SERIES).text(BTN_CARTOONS).row();
  kb.text(BTN_SEARCH).text(BTN_HELP);
  return kb.resized().persistent();
}

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function sendMovieCards(ctx, items, webappUrl, headerText) {
  if (!items || items.length === 0) {
    return ctx.reply('😔 Afsuski, hech narsa topilmadi. Boshqa so‘z bilan qidirib ko‘ring.');
  }

  if (headerText) {
    await ctx.reply(headerText, { parse_mode: 'HTML' });
  }

  // Send top 5 movies as compact cards with Watch button
  const slice = items.slice(0, 5);
  for (const movie of slice) {
    const caption =
      `<b>${escapeHtml(movie.title)}</b>\n` +
      `📌 ${escapeHtml(movie.type)}` +
      (movie.misc ? ` • ${escapeHtml(movie.misc)}` : '');

    const inline = new InlineKeyboard();
    if (isValidHttpsUrl(webappUrl)) {
      const watchUrl = buildWebAppUrl(webappUrl, { movie: movie.url });
      inline.webApp('▶️ Playerda ko‘rish', watchUrl);
    } else {
      inline.url('🌐 Saytda ochish', movie.url);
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
      // Fallback without photo if Telegram cannot fetch poster
      await ctx.reply(caption, {
        parse_mode: 'HTML',
        reply_markup: inline,
      });
    }
  }

  if (isValidHttpsUrl(webappUrl) && items.length > 5) {
    const moreKb = new InlineKeyboard().webApp(
      `📂 Barchasini ko‘rish (${items.length}+)`,
      webappUrl
    );
    await ctx.reply('Yana ko‘proq kinolarni ko‘rish uchun ilovani oching:', {
      reply_markup: moreKb,
    });
  }
}

function startBot({ token, webappUrl }) {
  if (!token || token.includes('YOUR_TELEGRAM_BOT_TOKEN')) {
    console.log('[bot] BOT_TOKEN not set in .env — running WebApp/API server only.');
    return null;
  }

  const bot = new Bot(token);
  const bottomKb = createBottomKeyboard(webappUrl);

  // Set bottom-left Chat Menu Button (always visible next to input bar)
  bot.api
    .setMyCommands([
      { command: 'start', description: 'Botni ishga tushirish va menyuni ochish' },
      { command: 'new', description: 'Yangi kinolar (hdrezka.film/new)' },
      { command: 'films', description: 'Filmlar' },
      { command: 'series', description: 'Seriallar' },
      { command: 'help', description: 'Yordam' },
    ])
    .catch((err) => console.warn('[bot] setMyCommands failed:', err.message));

  if (isValidHttpsUrl(webappUrl)) {
    bot.api
      .setChatMenuButton({
        menu_button: {
          type: 'web_app',
          text: '🎬 Kinolar',
          web_app: { url: buildWebAppUrl(webappUrl, { cat: 'new' }) },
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

  bot.command('new', async (ctx) => {
    await ctx.replyWithChatAction('typing');
    try {
      const data = await getMovies({ category: 'new', page: 1 });
      await sendMovieCards(ctx, data.items, webappUrl, '🆕 <b>Eng yangi kinolar:</b>');
    } catch (e) {
      await ctx.reply(`❌ Xatolik yuz berdi: ${e.message}`);
    }
  });

  bot.command('films', async (ctx) => {
    await ctx.replyWithChatAction('typing');
    try {
      const data = await getMovies({ category: 'filmy', page: 1 });
      await sendMovieCards(ctx, data.items, webappUrl, '🔥 <b>Filmlar:</b>');
    } catch (e) {
      await ctx.reply(`❌ Xatolik yuz berdi: ${e.message}`);
    }
  });

  bot.command('series', async (ctx) => {
    await ctx.replyWithChatAction('typing');
    try {
      const data = await getMovies({ category: 'serialy', page: 1 });
      await sendMovieCards(ctx, data.items, webappUrl, '📺 <b>Seriallar:</b>');
    } catch (e) {
      await ctx.reply(`❌ Xatolik yuz berdi: ${e.message}`);
    }
  });

  bot.command('help', async (ctx) => {
    const text =
      `ℹ️ <b>Qanday foydalaniladi?</b>\n\n` +
      `1️⃣ Pastdagi <b>${BTN_OPEN_APP}</b> tugmasini (yoki chatning pastki chap burchagidagi <b>🎬 Kinolar</b> tugmasini) bosing.\n` +
      `2️⃣ Yoki istalgan kino nomini chatga yozing — men topib beraman.\n` +
      `3️⃣ Player ichida:\n` +
      `   • Chap/o‘ng tomonga 2 marta bosing — ±10 soniya\n` +
      `   • Ekran ostidagi tugmalar: sifat, tezlik, ovoz, to‘liq ekran, PiP\n` +
      `   • Agar asosiy player ishlamasa — zaxira playerlarga o‘tish mumkin.`;
    await ctx.reply(text, { parse_mode: 'HTML', reply_markup: bottomKb });
  });

  // Handle bottom keyboard buttons
  bot.hears(BTN_NEW, async (ctx) => {
    await ctx.replyWithChatAction('typing');
    try {
      const data = await getMovies({ category: 'new', page: 1 });
      await sendMovieCards(ctx, data.items, webappUrl, '🆕 <b>Eng yangi kinolar:</b>');
    } catch (e) {
      await ctx.reply(`❌ Xatolik yuz berdi: ${e.message}`);
    }
  });

  bot.hears(BTN_FILMS, async (ctx) => {
    await ctx.replyWithChatAction('typing');
    try {
      const data = await getMovies({ category: 'filmy', page: 1 });
      await sendMovieCards(ctx, data.items, webappUrl, '🔥 <b>Filmlar:</b>');
    } catch (e) {
      await ctx.reply(`❌ Xatolik yuz berdi: ${e.message}`);
    }
  });

  bot.hears(BTN_SERIES, async (ctx) => {
    await ctx.replyWithChatAction('typing');
    try {
      const data = await getMovies({ category: 'serialy', page: 1 });
      await sendMovieCards(ctx, data.items, webappUrl, '📺 <b>Seriallar:</b>');
    } catch (e) {
      await ctx.reply(`❌ Xatolik yuz berdi: ${e.message}`);
    }
  });

  bot.hears(BTN_CARTOONS, async (ctx) => {
    await ctx.replyWithChatAction('typing');
    try {
      const data = await getMovies({ category: 'multfilmy', page: 1 });
      await sendMovieCards(ctx, data.items, webappUrl, '🎨 <b>Multfilmlar:</b>');
    } catch (e) {
      await ctx.reply(`❌ Xatolik yuz berdi: ${e.message}`);
    }
  });

  bot.hears(BTN_SEARCH, async (ctx) => {
    await ctx.reply(
      '🔍 Qidirish uchun kino yoki serial nomini shunchaki shu yerga yozing.\nMasalan: <code>Криминал</code> yoki <code>Avatar</code>',
      { parse_mode: 'HTML', reply_markup: bottomKb }
    );
  });

  bot.hears(BTN_HELP, async (ctx) => {
    await ctx.reply(
      'Pastdagi menyudan bo‘lim tanlang yoki kino nomini yozing. Player avtomatik ravishda telefonga (Android / iOS) moslashadi.',
      { reply_markup: bottomKb }
    );
  });

  // Plain text => movie search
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
        `🔍 <b>"${escapeHtml(query)}"</b> bo‘yicha natijalar:`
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
