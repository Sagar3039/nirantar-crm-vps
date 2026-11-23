/** Emoji for the composer picker: categories of [emoji, search words]. Pure data + helpers, no React. */

const parse = (s) => s.trim().split("|").map((e) => {
  const [char, ...words] = e.trim().split(" ");
  return [char, words.join(" ")];
});

export const EMOJI_CATEGORIES = [
  {
    id: "smileys", name: "Smileys", icon: "😀", emojis: parse(`
😀 grinning smile happy|😃 smiley happy joy|😄 smile happy laugh|😁 grin beaming|😆 laughing lol|😅 sweat smile relief|😂 joy tears laugh lol|🤣 rofl rolling laugh|😊 blush smile happy|😇 innocent halo angel|🙂 slight smile|🙃 upside down|😉 wink|😌 relieved calm|😍 heart eyes love|🥰 love hearts adore|😘 kiss blow|😋 yum tasty|😛 tongue|😜 wink tongue crazy|🤪 zany crazy|🤨 raised eyebrow doubt|🧐 monocle curious|🤓 nerd geek|😎 cool sunglasses|🤩 star struck wow|🥳 party celebrate birthday|😏 smirk|😒 unamused meh|😞 disappointed sad|😔 pensive sad|😟 worried|😕 confused|🙁 frown sad|😣 persevere|😖 confounded|😫 tired|😩 weary|🥺 pleading please|😢 cry sad tear|😭 sob crying|😤 triumph huff|😠 angry mad|😡 rage angry|🤯 mind blown shocked|😳 flushed embarrassed|🥵 hot sweating|🥶 cold freezing|😱 scream fear|😨 fearful scared|😰 anxious sweat|🤗 hug hugging|🤔 thinking hmm|🤭 hand over mouth oops|🤫 shush quiet secret|😶 no mouth speechless|😐 neutral|😑 expressionless|😬 grimace awkward|🙄 eye roll|😯 hushed surprised|😲 astonished shocked|🥱 yawn bored|😴 sleeping zzz|🤤 drool|😪 sleepy|😵 dizzy|🤐 zipper mouth|🤢 nauseated sick|🤮 vomit sick|🤧 sneeze sick|😷 mask sick|🤒 thermometer ill|🤕 bandage hurt|🤑 money mouth rich|🤠 cowboy|😈 devil smiling|👻 ghost|💀 skull dead|🤖 robot bot|😺 cat smile|🙈 see no evil monkey|🙉 hear no evil|🙊 speak no evil`),
  },
  {
    id: "people", name: "People & gestures", icon: "👋", emojis: parse(`
👋 wave hello hi bye|🤚 raised back hand|🖐️ hand fingers|✋ raised hand stop|🖖 vulcan|👌 ok perfect|🤌 pinched fingers|✌️ victory peace|🤞 crossed fingers luck|🤟 love you|🤘 rock horns|🤙 call me shaka|👈 point left|👉 point right|👆 point up|👇 point down|☝️ index up|👍 thumbs up like yes|👎 thumbs down dislike no|✊ fist|👊 punch fist bump|👏 clap applause|🙌 raise hands celebrate|👐 open hands|🤲 palms up|🤝 handshake deal agreement|🙏 pray thanks please namaste|✍️ writing|💅 nail polish|💪 muscle strong flex|🧠 brain smart|👀 eyes look|👁️ eye|👂 ear listen|👃 nose|👄 mouth lips|🫶 heart hands love|👶 baby|🧒 child kid|👦 boy|👧 girl|🧑 person|👨 man|👩 woman|🧓 older person|👴 old man|👵 old woman|🙋 raising hand question|🙆 ok gesture|🙅 no gesture|🤷 shrug|🤦 facepalm|💁 tipping hand info|🙇 bow|👨‍💻 developer coder|👩‍💻 technologist|👨‍💼 office worker manager|👩‍💼 business woman|👨‍🍳 cook chef|👩‍⚕️ doctor health|👨‍🏫 teacher|👮 police|🕵️ detective|💃 dancing woman|🕺 dancing man|👫 couple|👪 family`),
  },
  {
    id: "nature", name: "Animals & nature", icon: "🐶", emojis: parse(`
🐶 dog puppy|🐱 cat kitten|🐭 mouse|🐰 rabbit bunny|🦊 fox|🐻 bear|🐼 panda|🐨 koala|🐯 tiger|🦁 lion|🐮 cow|🐷 pig|🐸 frog|🐵 monkey|🐔 chicken|🐧 penguin|🐦 bird|🦆 duck|🦅 eagle|🦉 owl|🐴 horse|🦄 unicorn|🐝 bee|🦋 butterfly|🐢 turtle|🐍 snake|🐘 elephant|🐬 dolphin|🐳 whale|🐟 fish|🌸 cherry blossom flower|🌹 rose flower|🌻 sunflower|🌼 blossom|🌷 tulip|🌱 seedling grow|🌲 tree evergreen|🌴 palm tree|🍀 four leaf clover luck|🍁 maple leaf autumn|🌍 earth globe world|🌙 moon night|⭐ star|🌟 glowing star|✨ sparkles|⚡ lightning zap|🔥 fire hot lit|🌈 rainbow|☀️ sun sunny|⛅ cloud sun|🌧️ rain|❄️ snow cold|🌊 wave ocean|💧 droplet water`),
  },
  {
    id: "food", name: "Food & drink", icon: "🍕", emojis: parse(`
🍎 apple|🍊 orange|🍋 lemon|🍌 banana|🍉 watermelon|🍇 grapes|🍓 strawberry|🥭 mango|🍍 pineapple|🥥 coconut|🥑 avocado|🍅 tomato|🌶️ chilli pepper spicy|🌽 corn|🥕 carrot|🥔 potato|🍞 bread|🧀 cheese|🍳 egg cooking|🍔 burger|🍟 fries|🍕 pizza|🌭 hot dog|🌮 taco|🍛 curry rice|🍜 noodles ramen|🍝 pasta|🍣 sushi|🍱 bento|🥗 salad|🍲 stew pot|🍦 ice cream|🍩 donut|🍪 cookie|🎂 birthday cake|🍰 cake slice|🧁 cupcake|🍫 chocolate|🍬 candy sweet|🍯 honey|☕ coffee tea hot|🍵 tea|🥤 soft drink|🧃 juice|🍺 beer|🍷 wine|🥂 cheers toast celebrate|🍾 champagne celebrate`),
  },
  {
    id: "activity", name: "Activities & travel", icon: "⚽", emojis: parse(`
⚽ football soccer|🏏 cricket|🏀 basketball|🏈 american football|🎾 tennis|🏸 badminton|🏓 ping pong|🏆 trophy winner award|🥇 gold medal first|🥈 silver medal|🥉 bronze medal|🎯 target goal bullseye|🎮 video game|🎲 dice game|🎨 art palette|🎬 movie film clapper|🎤 microphone sing|🎧 headphones music|🎵 music note|🎶 music notes|🎸 guitar|🎹 piano|🧘 yoga meditate|🏃 running|🚴 cycling|🏋️ weight lifting gym|🚗 car|🚕 taxi|🚌 bus|🚆 train|✈️ airplane flight travel|🚀 rocket launch|🛵 scooter|🚲 bicycle|⛵ boat|🏠 house home|🏢 office building|🏥 hospital|🏫 school|🏨 hotel|⛪ church|🕌 mosque|🛕 temple|🗺️ map|🏖️ beach|⛰️ mountain|🗽 statue liberty|🎡 ferris wheel|🎉 party popper celebrate|🎊 confetti|🎁 gift present|🎈 balloon|🪔 diya diwali lamp|🎆 fireworks|🎇 sparkler`),
  },
  {
    id: "objects", name: "Objects", icon: "💡", emojis: parse(`
📱 phone mobile|💻 laptop computer|🖥️ desktop|⌨️ keyboard|🖨️ printer|📷 camera photo|🎥 video camera|📺 tv|📞 telephone call|☎️ phone|📠 fax|⏰ alarm clock|⌛ hourglass time|📅 calendar date|🗓️ calendar spiral|📆 tear off calendar|📈 chart up growth|📉 chart down|📊 bar chart stats|📋 clipboard|📌 pin|📍 location pin|📎 paperclip attach|✂️ scissors|🖊️ pen|✏️ pencil|📝 memo note write|📁 folder|📂 open folder|📄 document page|📑 bookmark tabs|📚 books|📖 book open|🔖 bookmark|🏷️ label tag|💰 money bag|💵 dollar cash|💳 credit card|🧾 receipt invoice|💎 gem diamond|⚖️ scales law|🔑 key|🔒 lock secure|🔓 unlock|🔔 bell notification|📢 loudspeaker announce|📣 megaphone|💡 bulb idea|🔦 flashlight|🛒 shopping cart|🛍️ shopping bags|📦 package box delivery|✉️ envelope email|📧 email|📨 incoming envelope|📩 envelope arrow|📮 postbox|🗳️ ballot|🔗 link|🧲 magnet|🛠️ tools|⚙️ gear settings|🧪 test tube|💊 pill medicine|🩺 stethoscope doctor`),
  },
  {
    id: "symbols", name: "Symbols", icon: "❤️", emojis: parse(`
❤️ red heart love|🧡 orange heart|💛 yellow heart|💚 green heart|💙 blue heart|💜 purple heart|🖤 black heart|🤍 white heart|🤎 brown heart|💔 broken heart|❣️ heart exclamation|💕 two hearts|💞 revolving hearts|💓 beating heart|💗 growing heart|💖 sparkling heart|💘 cupid arrow|💝 heart ribbon gift|✅ check done yes|☑️ ballot check|✔️ check mark|❌ cross no wrong|❎ cross mark button|➕ plus add|➖ minus|➗ divide|✖️ multiply|❓ question|❗ exclamation important|‼️ double exclamation|⚠️ warning caution|🚫 prohibited no|⛔ no entry|🔴 red circle|🟠 orange circle|🟡 yellow circle|🟢 green circle|🔵 blue circle|🟣 purple circle|⚫ black circle|⚪ white circle|🔺 red triangle up|🔻 red triangle down|🔶 orange diamond|🔷 blue diamond|💯 hundred perfect|🆕 new|🆓 free|🆗 ok|🆙 up|🔝 top|🔜 soon|🔛 on|🔙 back|➡️ right arrow|⬅️ left arrow|⬆️ up arrow|⬇️ down arrow|↗️ up right arrow|🔄 refresh repeat|🔁 repeat|▶️ play|⏸️ pause|⏹️ stop|⏩ fast forward|🔊 speaker loud|🔇 mute|📶 signal|♻️ recycle|™️ trademark|©️ copyright|®️ registered|#️⃣ hash|*️⃣ asterisk|1️⃣ one|2️⃣ two|3️⃣ three|₹ rupee inr`),
  },
];

const RECENT_KEY = "nirantar.recentEmojis";
const RECENT_MAX = 24;

/** Recently used emoji (most recent first), from localStorage. */
export function loadRecentEmojis(storage = globalThis.localStorage) {
  try {
    const v = JSON.parse(storage?.getItem(RECENT_KEY) || "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string" && x).slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

/** Put `emoji` first in the recent list and save it; returns the new list. */
export function rememberEmoji(emoji, storage = globalThis.localStorage) {
  const next = [emoji, ...loadRecentEmojis(storage).filter((e) => e !== emoji)].slice(0, RECENT_MAX);
  try { storage?.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* storage full or blocked */ }
  return next;
}

/** Emoji whose search words contain every word of `query` (in category order). */
export function searchEmojis(query) {
  const words = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const out = [];
  for (const c of EMOJI_CATEGORIES) {
    for (const [char, names] of c.emojis) {
      if (words.every((w) => names.includes(w))) out.push([char, names]);
    }
  }
  return out;
}

/** The words for an emoji (for its title / aria-label), or "" when unknown. */
export function emojiName(char) {
  for (const c of EMOJI_CATEGORIES) {
    const hit = c.emojis.find(([e]) => e === char);
    if (hit) return hit[1].split(" ")[0].replace(/_/g, " ");
  }
  return "";
}
