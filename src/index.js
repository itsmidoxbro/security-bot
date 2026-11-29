require("dotenv").config();
const { Client, GatewayIntentBits, Partials, REST, Routes, SlashCommandBuilder, PermissionFlagsBits, ChannelType, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, Events, AttachmentBuilder } = require("discord.js");
const { Pool } = require("pg");

const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.DISCORD_CLIENT_ID;
const GUILD_ID = process.env.DISCORD_GUILD_ID;
const OWNER_ID = process.env.OWNER_ID || "1446467789643579556";
const PREFIX = process.env.PREFIX || "!";
const DATABASE_URL = process.env.DATABASE_URL;
const WELCOME_CHANNEL_ID = process.env.WELCOME_CHANNEL_ID;
const LOG_CHANNEL_ID = process.env.LOG_CHANNEL_ID;
const AUTOROLE_ID = process.env.AUTOROLE_ID;
const BANNED_WORDS = (process.env.BANNED_WORDS || "").split(",").map(w => w.trim().toLowerCase()).filter(Boolean);
const STRIKE_LIMIT = Number(process.env.STRIKE_LIMIT) || 3;
const STRIKE_TIMEOUT_MINUTES = Number(process.env.STRIKE_TIMEOUT_MINUTES) || 60;
const PHISHING_PATTERNS = [/discord(?:app)?-?(?:gift|nitro)[\w.-]*\.(?:ru|xyz|top|click)/i, /free-?nitro/i, /steam(?:community)?-?[\w-]*\.(?:ru|xyz|top|click)/i];

if (!TOKEN || !CLIENT_ID) throw new Error("Set DISCORD_TOKEN and DISCORD_CLIENT_ID in Hostless environment variables.");

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildMessages, GatewayIntentBits.GuildMessageReactions, GatewayIntentBits.MessageContent],
  partials: [Partials.Channel, Partials.Message, Partials.GuildMember, Partials.Reaction]
});
const db = DATABASE_URL ? new Pool({ connectionString: DATABASE_URL, ssl: process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: false } : undefined }) : null;
if (db) db.on("error", error => console.error("Database pool error:", error));

const ENV_STAFF_ROLE_ID = process.env.STAFF_ROLE_ID;
const staffRoles = new Map();
const staffRoleFor = guildId => staffRoles.get(guildId) || ENV_STAFF_ROLE_ID || null;
const ownerOnly = id => id === OWNER_ID;
function isStaff(member) {
  if (!member) return false;
  if (member.permissions.has(PermissionFlagsBits.ManageChannels)) return true;
  const roleId = staffRoleFor(member.guild.id);
  return Boolean(roleId && member.roles.cache.has(roleId));
}
async function canControl(guild, userId) {
  if (ownerOnly(userId)) return true;
  const member = await guild.members.fetch(userId).catch(()=>null);
  return Boolean(member?.permissions.has(PermissionFlagsBits.Administrator));
}
const clean = value => String(value || "").slice(0, 1900);
const field = value => String(value || "-").slice(0, 1000);
const unix = date => `<t:${Math.floor(date.getTime() / 1000)}:D>`;
const NO_DB = "فعّل DATABASE_URL (PostgreSQL) عشان الميزة دي تشتغل.";
const DEFAULT_ALIASES = { t: "timeout", w: "warn", ws: "warnings", b: "ban", k: "kick", c: "clear", s: "say", r: "reply", ui: "userinfo" };
const ALIASES = (() => {
  if (!process.env.PREFIX_ALIASES) return DEFAULT_ALIASES;
  try { return JSON.parse(process.env.PREFIX_ALIASES); }
  catch { console.error("PREFIX_ALIASES is not valid JSON, using defaults."); return DEFAULT_ALIASES; }
})();
const ACTION_AR = { ban: "حظر", kick: "طرد", timeout: "تايم أوت" };
const ACTION_EMOJI = { ban: "🔨", kick: "👢", timeout: "⏳" };

function actionNotice(action, target, reason, minutes) {
  const duration = action === "timeout" ? ` لمدة ${minutes} دقيقة` : "";
  return `${ACTION_EMOJI[action]} تم عمل ${ACTION_AR[action]} على ${target.user.tag}${duration}.\nالسبب: ${reason}`;
}

async function setupDb() {
  if (!db) return;
  await db.query("CREATE TABLE IF NOT EXISTS tickets (id BIGSERIAL PRIMARY KEY, guild_id TEXT NOT NULL, channel_id TEXT UNIQUE NOT NULL, user_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at TIMESTAMPTZ DEFAULT NOW())");
  await db.query("CREATE TABLE IF NOT EXISTS staff_points (guild_id TEXT NOT NULL, user_id TEXT NOT NULL, points INTEGER NOT NULL DEFAULT 0 CHECK(points >= 0), PRIMARY KEY(guild_id,user_id))");
  await db.query("CREATE TABLE IF NOT EXISTS warnings (id BIGSERIAL PRIMARY KEY, guild_id TEXT NOT NULL, user_id TEXT NOT NULL, moderator_id TEXT NOT NULL, reason TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW())");
  await db.query("CREATE INDEX IF NOT EXISTS warnings_guild_user_idx ON warnings(guild_id,user_id)");
  await db.query("CREATE TABLE IF NOT EXISTS reaction_roles (guild_id TEXT NOT NULL, message_id TEXT NOT NULL, emoji TEXT NOT NULL, role_id TEXT NOT NULL, PRIMARY KEY(message_id,emoji))");
  await db.query("CREATE TABLE IF NOT EXISTS user_notes (id BIGSERIAL PRIMARY KEY, guild_id TEXT NOT NULL, user_id TEXT NOT NULL, author_id TEXT NOT NULL, note TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW())");
  await db.query("CREATE TABLE IF NOT EXISTS giveaways (message_id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, host_id TEXT NOT NULL, prize TEXT NOT NULL, winners INT NOT NULL, ends_at BIGINT NOT NULL, ended BOOLEAN NOT NULL DEFAULT FALSE)");
  await db.query("CREATE TABLE IF NOT EXISTS giveaway_entries (message_id TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY(message_id,user_id))");
  await db.query("CREATE TABLE IF NOT EXISTS birthdays (guild_id TEXT NOT NULL, user_id TEXT NOT NULL, day INT NOT NULL, month INT NOT NULL, last_announced_year INT, PRIMARY KEY(guild_id,user_id))");
  await db.query("CREATE TABLE IF NOT EXISTS shop_items (id BIGSERIAL PRIMARY KEY, guild_id TEXT NOT NULL, name TEXT NOT NULL, price BIGINT NOT NULL CHECK(price>0), UNIQUE(guild_id,name))");
  await db.query("CREATE TABLE IF NOT EXISTS user_items (guild_id TEXT NOT NULL, user_id TEXT NOT NULL, item TEXT NOT NULL, qty INT NOT NULL DEFAULT 0, PRIMARY KEY(guild_id,user_id,item))");
  await db.query("CREATE TABLE IF NOT EXISTS cases (id BIGSERIAL PRIMARY KEY, guild_id TEXT NOT NULL, user_id TEXT NOT NULL, moderator_id TEXT NOT NULL, action TEXT NOT NULL, reason TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW())");
  await db.query("CREATE TABLE IF NOT EXISTS stats_channels (channel_id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, kind TEXT NOT NULL)");
  await db.query("CREATE TABLE IF NOT EXISTS guild_settings (guild_id TEXT PRIMARY KEY, staff_role_id TEXT)");
  const settings = await db.query("SELECT guild_id, staff_role_id FROM guild_settings WHERE staff_role_id IS NOT NULL");
  for (const row of settings.rows) staffRoles.set(row.guild_id, row.staff_role_id);
  await db.query("CREATE TABLE IF NOT EXISTS balances (guild_id TEXT NOT NULL, user_id TEXT NOT NULL, coins BIGINT NOT NULL DEFAULT 0, last_daily TIMESTAMPTZ, last_work TIMESTAMPTZ, PRIMARY KEY(guild_id,user_id))");
  await db.query("CREATE TABLE IF NOT EXISTS levels (guild_id TEXT NOT NULL, user_id TEXT NOT NULL, xp BIGINT NOT NULL DEFAULT 0, PRIMARY KEY(guild_id,user_id))");
}

const commands = [
  new SlashCommandBuilder().setName("ping").setDescription("قياس سرعة البوت"),
  new SlashCommandBuilder().setName("help").setDescription("عرض قائمة الأوامر"),
  new SlashCommandBuilder().setName("userinfo").setDescription("عرض معلومات عن عضو").addUserOption(o=>o.setName("user").setDescription("العضو")),
  new SlashCommandBuilder().setName("announce").setDescription("نشر إعلان في الروم الحالي").setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild).addStringOption(o=>o.setName("title").setDescription("العنوان").setRequired(true)).addStringOption(o=>o.setName("message").setDescription("نص الإعلان").setRequired(true)),
  new SlashCommandBuilder().setName("ticket-add").setDescription("إضافة عضو للتكت الحالي").setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels).addUserOption(o=>o.setName("user").setDescription("العضو").setRequired(true)),
  new SlashCommandBuilder().setName("say").setDescription("إرسال رسالة (للأدمن)").setDefaultMemberPermissions(PermissionFlagsBits.Administrator).addStringOption(o=>o.setName("message").setDescription("الرسالة").setRequired(true)).addUserOption(o=>o.setName("user").setDescription("منشن اختياري")).addIntegerOption(o=>o.setName("count").setDescription("عدد المرات من 1 لـ 20").setMinValue(1).setMaxValue(20)),
  new SlashCommandBuilder().setName("reply").setDescription("الرد على رسالة بالـ ID (للأدمن)").setDefaultMemberPermissions(PermissionFlagsBits.Administrator).addStringOption(o=>o.setName("message_id").setDescription("ID الرسالة").setRequired(true)).addStringOption(o=>o.setName("message").setDescription("نص الرد").setRequired(true)),
  new SlashCommandBuilder().setName("ban").setDescription("حظر عضو").setDefaultMemberPermissions(PermissionFlagsBits.BanMembers).addUserOption(o=>o.setName("user").setDescription("العضو").setRequired(true)).addStringOption(o=>o.setName("reason").setDescription("السبب")),
  new SlashCommandBuilder().setName("kick").setDescription("طرد عضو").setDefaultMemberPermissions(PermissionFlagsBits.KickMembers).addUserOption(o=>o.setName("user").setDescription("العضو").setRequired(true)).addStringOption(o=>o.setName("reason").setDescription("السبب")),
  new SlashCommandBuilder().setName("timeout").setDescription("تايم أوت لعضو").setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers).addUserOption(o=>o.setName("user").setDescription("العضو").setRequired(true)).addIntegerOption(o=>o.setName("minutes").setDescription("الدقايق").setRequired(true).setMinValue(1).setMaxValue(40320)).addStringOption(o=>o.setName("reason").setDescription("السبب")),
  new SlashCommandBuilder().setName("warn").setDescription("تحذير عضو").setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers).addUserOption(o=>o.setName("user").setDescription("العضو").setRequired(true)).addStringOption(o=>o.setName("reason").setDescription("السبب").setRequired(true)),
  new SlashCommandBuilder().setName("warnings").setDescription("عرض تحذيرات عضو").setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers).addUserOption(o=>o.setName("user").setDescription("العضو").setRequired(true)),
  new SlashCommandBuilder().setName("clear").setDescription("مسح من 1 لـ 100 رسالة").setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages).addIntegerOption(o=>o.setName("amount").setDescription("العدد").setRequired(true).setMinValue(1).setMaxValue(100)),
  new SlashCommandBuilder().setName("ticket-panel").setDescription("نشر لوحة التكتات (للأدمن)").setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
  new SlashCommandBuilder().setName("lock").setDescription("قفل الروم الحالي عن الكتابة للكل").setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels),
  new SlashCommandBuilder().setName("unlock").setDescription("فتح الروم الحالي للكتابة").setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels),
  new SlashCommandBuilder().setName("slowmode").setDescription("تحديد وقت الانتظار بين الرسايل بالثواني (0 للإلغاء)").setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels).addIntegerOption(o=>o.setName("seconds").setDescription("الثواني من 0 لـ 21600").setRequired(true).setMinValue(0).setMaxValue(21600)),
  new SlashCommandBuilder().setName("serverinfo").setDescription("عرض معلومات السيرفر"),
  new SlashCommandBuilder().setName("avatar").setDescription("عرض صورة عضو").addUserOption(o=>o.setName("user").setDescription("العضو")),
  new SlashCommandBuilder().setName("poll").setDescription("إنشاء تصويت بسيط").addStringOption(o=>o.setName("question").setDescription("السؤال").setRequired(true)).addStringOption(o=>o.setName("option1").setDescription("الاختيار الأول").setRequired(true)).addStringOption(o=>o.setName("option2").setDescription("الاختيار التاني").setRequired(true)).addStringOption(o=>o.setName("option3").setDescription("اختيار تالت (اختياري)")),
  new SlashCommandBuilder().setName("role-add").setDescription("إعطاء رول لعضو").setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles).addUserOption(o=>o.setName("user").setDescription("العضو").setRequired(true)).addRoleOption(o=>o.setName("role").setDescription("الرول").setRequired(true)),
  new SlashCommandBuilder().setName("role-remove").setDescription("شيل رول من عضو").setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles).addUserOption(o=>o.setName("user").setDescription("العضو").setRequired(true)).addRoleOption(o=>o.setName("role").setDescription("الرول").setRequired(true)),
  new SlashCommandBuilder().setName("balance").setDescription("عرض رصيد عضو").addUserOption(o=>o.setName("user").setDescription("العضو")),
  new SlashCommandBuilder().setName("daily").setDescription("خد مكافأة يومية 500 🪙 (كل 24 ساعة)"),
  new SlashCommandBuilder().setName("work").setDescription("اشتغل واكسب فلوس (كل ساعة)"),
  new SlashCommandBuilder().setName("pay").setDescription("ادّي فلوس لعضو").addUserOption(o=>o.setName("user").setDescription("العضو").setRequired(true)).addIntegerOption(o=>o.setName("amount").setDescription("المبلغ").setRequired(true).setMinValue(1).setMaxValue(1000000)),
  new SlashCommandBuilder().setName("rank").setDescription("عرض المستوى والـ XP").addUserOption(o=>o.setName("user").setDescription("العضو")),
  new SlashCommandBuilder().setName("leaderboard").setDescription("أعلى 10 أعضاء في الـ XP"),
  new SlashCommandBuilder().setName("reaction-role").setDescription("ربط رول برياكشن على رسالة (للأدمن)").setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles).addStringOption(o=>o.setName("message_id").setDescription("ID الرسالة").setRequired(true)).addStringOption(o=>o.setName("emoji").setDescription("الإيموجي").setRequired(true)).addRoleOption(o=>o.setName("role").setDescription("الرول").setRequired(true)),
  new SlashCommandBuilder().setName("note").setDescription("إضافة ملاحظة على عضو (للمودريتورز)").setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers).addUserOption(o=>o.setName("user").setDescription("العضو").setRequired(true)).addStringOption(o=>o.setName("text").setDescription("الملاحظة").setRequired(true)),
  new SlashCommandBuilder().setName("notes").setDescription("عرض ملاحظات عضو (للمودريتورز)").setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers).addUserOption(o=>o.setName("user").setDescription("العضو").setRequired(true)),
  new SlashCommandBuilder().setName("stats-channel").setDescription("إنشاء قناة إحصائيات بتتحدث كل 10 دقايق (للأدمن)").setDefaultMemberPermissions(PermissionFlagsBits.Administrator).addStringOption(o=>o.setName("type").setDescription("النوع").setRequired(true).addChoices({name:"الأعضاء",value:"members"},{name:"البوتات",value:"bots"})),
  new SlashCommandBuilder().setName("birthday").setDescription("سجّل عيد ميلادك").addIntegerOption(o=>o.setName("day").setDescription("اليوم").setRequired(true).setMinValue(1).setMaxValue(31)).addIntegerOption(o=>o.setName("month").setDescription("الشهر").setRequired(true).setMinValue(1).setMaxValue(12)),
  new SlashCommandBuilder().setName("birthday-check").setDescription("عرض عيد ميلاد عضو (للمودريتورز)").setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers).addUserOption(o=>o.setName("user").setDescription("العضو").setRequired(true)),
  new SlashCommandBuilder().setName("shop-add").setDescription("إضافة عنصر للمتجر (للأدمن)").setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild).addStringOption(o=>o.setName("name").setDescription("اسم العنصر").setRequired(true)).addIntegerOption(o=>o.setName("price").setDescription("السعر").setRequired(true).setMinValue(1).setMaxValue(1000000)),
  new SlashCommandBuilder().setName("shop").setDescription("عرض المتجر"),
  new SlashCommandBuilder().setName("buy").setDescription("شراء عنصر من المتجر").addStringOption(o=>o.setName("item").setDescription("اسم العنصر").setRequired(true)),
  new SlashCommandBuilder().setName("inventory").setDescription("عرض جرد عضو").addUserOption(o=>o.setName("user").setDescription("العضو")),
  new SlashCommandBuilder().setName("massban").setDescription("حظر عدة أعضاء بالـ IDs (للأدمن)").setDefaultMemberPermissions(PermissionFlagsBits.BanMembers).addStringOption(o=>o.setName("ids").setDescription("IDs مفصولة بمسافات (لحد 20)").setRequired(true)).addStringOption(o=>o.setName("reason").setDescription("السبب")),
  new SlashCommandBuilder().setName("cases").setDescription("عرض سجل الإجراءات على عضو (للمودريتورز)").setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers).addUserOption(o=>o.setName("user").setDescription("العضو").setRequired(true)),
  new SlashCommandBuilder().setName("coinflip").setDescription("ارمي عملة واراهن بفلوسك").addIntegerOption(o=>o.setName("amount").setDescription("المبلغ").setRequired(true).setMinValue(1).setMaxValue(100000)).addStringOption(o=>o.setName("side").setDescription("الوش أو الكتابة").setRequired(true).addChoices({name:"وش",value:"heads"},{name:"كتابة",value:"tails"})),
  new SlashCommandBuilder().setName("slots").setDescription("العب سلوتس وراهن بفلوسك").addIntegerOption(o=>o.setName("amount").setDescription("المبلغ").setRequired(true).setMinValue(1).setMaxValue(100000)),
  new SlashCommandBuilder().setName("event").setDescription("إنشاء حدث وتسجيل حضور (للأدمن)").setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild).addStringOption(o=>o.setName("title").setDescription("اسم الحدث").setRequired(true)).addIntegerOption(o=>o.setName("minutes").setDescription("يبدأ بعد كام دقيقة").setRequired(true).setMinValue(1).setMaxValue(10080)),
  new SlashCommandBuilder().setName("giveaway").setDescription("بدء جيف أواي (للأدمن)").setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild).addStringOption(o=>o.setName("prize").setDescription("الجايزة").setRequired(true)).addStringOption(o=>o.setName("duration").setDescription("المدة مثل 30m أو 2h أو 1d").setRequired(true)).addIntegerOption(o=>o.setName("winners").setDescription("عدد الفائزين من 1 لـ 10").setMinValue(1).setMaxValue(10)),
  new SlashCommandBuilder().setName("giveaway-end").setDescription("إنهاء جيف أواي فوراً (للأدمن)").setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild).addStringOption(o=>o.setName("message_id").setDescription("ID رسالة الجيف أواي").setRequired(true)),
  new SlashCommandBuilder().setName("giveaway-reroll").setDescription("إعادة سحب الفائزين (للأدمن)").setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild).addStringOption(o=>o.setName("message_id").setDescription("ID رسالة الجيف أواي").setRequired(true)),
  new SlashCommandBuilder().setName("staff-role").setDescription("تحديد رتبة الستاف (للأدمن)").setDefaultMemberPermissions(PermissionFlagsBits.Administrator).addRoleOption(o=>o.setName("role").setDescription("رتبة الستاف").setRequired(true)),
  new SlashCommandBuilder().setName("points").setDescription("عرض نقاط الستاف").addUserOption(o=>o.setName("user").setDescription("عضو الستاف")),
  new SlashCommandBuilder().setName("addpoints").setDescription("إضافة نقاط ستاف (للأدمن)").setDefaultMemberPermissions(PermissionFlagsBits.Administrator).addUserOption(o=>o.setName("user").setDescription("عضو الستاف").setRequired(true)).addIntegerOption(o=>o.setName("amount").setDescription("النقاط").setRequired(true).setMinValue(1).setMaxValue(1000))
].map(x=>x.toJSON());

async function registerCommands() {
  const rest = new REST({version:"10"}).setToken(TOKEN);
  const route = GUILD_ID ? Routes.applicationGuildCommands(CLIENT_ID,GUILD_ID) : Routes.applicationCommands(CLIENT_ID);
  await rest.put(route,{body:commands});
}

async function modLog(guild, title, fields) {
  if (!LOG_CHANNEL_ID || !guild) return;
  const channel = guild.channels.cache.get(LOG_CHANNEL_ID) || await guild.channels.fetch(LOG_CHANNEL_ID).catch(()=>null);
  if (!channel?.isTextBased()) return;
  const embed = new EmbedBuilder().setColor(0xED4245).setTitle(title).setTimestamp()
    .addFields(fields.map(([name,value])=>({name,value:field(value),inline:true})));
  await channel.send({embeds:[embed],allowedMentions:{parse:[]}}).catch(console.error);
}

function moderationError(action, actor, target, me) {
  if (!target) return "العضو ده مش موجود في السيرفر.";
  const guild = target.guild;
  if (target.id === actor.id || target.id === me.id) return "مينفعش تعمل كده على الهدف ده.";
  if (target.id === guild.ownerId) return "مينفعش تعمل إجراء على أونر السيرفر.";
  if (actor.id !== guild.ownerId && target.roles.highest.position >= actor.roles.highest.position) return "لازم رولك يكون أعلى من رول العضو.";
  const allowed = action === "ban" ? target.bannable : action === "kick" ? target.kickable : target.moderatable;
  if (!allowed) return "مش قادر أعمل الإجراء ده. اتأكد من صلاحيات البوت وترتيب رولاته.";
  return null;
}

async function moderate(action, actor, target, reason, minutes, channel) {
  const error = moderationError(action, actor, target, target?.guild?.members.me);
  if (error) return error;
  const auditReason = reason.slice(0, 480);
  if (action === "ban") await target.ban({reason:auditReason});
  else if (action === "kick") await target.kick(auditReason);
  else await target.timeout(minutes * 60000, auditReason);
  const fields = [["الإجراء",action],["الهدف",target.user.tag],["المودريتور",actor.user.tag],["السبب",reason]];
  if (action === "timeout") fields.push(["المدة",minutes+" min"]);
  await addCase(target.guild.id, target.id, actor.id, action, reason);
  await modLog(target.guild, "مودريشن", fields);
  if (channel) await channel.send({content:actionNotice(action,target,reason,minutes),allowedMentions:{parse:[]}}).catch(console.error);
  return null;
}

async function automod(message) {
  if (message.author.bot || !message.guild || !message.content) return;
  if (message.member?.permissions.has(PermissionFlagsBits.ManageMessages)) return;
  const text = message.content.toLowerCase();
  let reason = null;
  if (BANNED_WORDS.some(word => text.includes(word))) reason = "كلمة ممنوعة";
  else if (PHISHING_PATTERNS.some(pattern => pattern.test(message.content))) reason = "رابط تصيد";
  if (!reason) return;
  await message.delete().catch(()=>{});
  const notice = await message.channel.send({content:message.author.toString()+" اتمسحت رسالتك: "+reason+"."}).catch(()=>null);
  if (notice) setTimeout(()=>notice.delete().catch(()=>{}), 5000);
  await modLog(message.guild,"أوتومود: رسالة اتمسحت",[["المستخدم",message.author.tag],["الروم",message.channel.name],["السبب",reason],["المحتوى",message.content]]);
}

async function applyStrikes(guild, user, total) {
  if (total < STRIKE_LIMIT) return null;
  const member = await guild.members.fetch(user.id).catch(()=>null);
  if (!member || !member.moderatable) return null;
  const reason = "Automatic timeout: reached "+total+" warnings";
  await member.timeout(STRIKE_TIMEOUT_MINUTES * 60000, reason);
  await modLog(guild,"تايم أوت تلقائي (تحذيرات)",[["الهدف",user.tag],["التحذيرات",total],["المدة",STRIKE_TIMEOUT_MINUTES+" min"]]);
  return STRIKE_TIMEOUT_MINUTES;
}

async function warnMember(channel, guild, user, moderator, reason) {
  await db.query("INSERT INTO warnings(guild_id,user_id,moderator_id,reason) VALUES($1,$2,$3,$4)",[guild.id,user.id,moderator.id,reason]);
  const r=await db.query("SELECT COUNT(*)::int AS total FROM warnings WHERE guild_id=$1 AND user_id=$2",[guild.id,user.id]);
  const total=r.rows[0].total;
  await addCase(guild.id,user.id,moderator.id,"warn",reason);
  await modLog(guild,"تحذير",[["الهدف",user.tag],["المودريتور",moderator.tag],["السبب",reason],["الإجمالي",total]]);
  const strike=await applyStrikes(guild,user,total);
  const notice=`⚠️ تحذير لـ ${user.tag} (الإجمالي: ${total}).\nالسبب: ${reason}`+(strike?`\n⏳ تم عمل تايم أوت تلقائي لمدة ${strike} دقيقة بسبب الوصول للحد.`:"");
  if (channel) await channel.send({content:notice,allowedMentions:{parse:[]}}).catch(console.error);
  return "تم تسجيل التحذير لـ "+user.tag+". الإجمالي: "+total+"."+(strike?" وتم عمل تايم أوت تلقائي.":"");
}

async function listWarnings(guild, user) {
  const r=await db.query("SELECT id,reason,created_at FROM warnings WHERE guild_id=$1 AND user_id=$2 ORDER BY id DESC LIMIT 10",[guild.id,user.id]);
  if(!r.rows.length) return user.tag+" مالوش أي تحذيرات.";
  const lines=r.rows.map(w=>"#"+w.id+" · "+unix(w.created_at)+" · "+w.reason);
  return clean(user.tag+" — آخر "+r.rows.length+" تحذيرات:\n"+lines.join("\n"));
}

const levelFor = xp => Math.floor(Math.sqrt(Number(xp) / 100));
const levelStartXp = lvl => lvl * lvl * 100;
const fmtCoins = n => Number(n).toLocaleString("en-US") + " 🪙";
const xpCooldowns = new Map();
const giveawayTimers = new Map();
const events = new Map();
const EPHEMERAL_COMMANDS = new Set(["giveaway-end","giveaway-reroll","giveaway","event","massban","shop-add","cases","birthday-check","reaction-role","note","notes","stats-channel","giveaway","say","reply","ban","kick","timeout","warn","warnings","clear","ticket-add","ticket-panel","addpoints","announce","lock","unlock","slowmode","role-add","role-remove","staff-role","poll"]);

function formatWait(ms) {
  const minutes = Math.ceil(ms / 60000);
  return minutes >= 60 ? `${Math.floor(minutes / 60)} ساعة و${minutes % 60} دقيقة` : `${minutes} دقيقة`;
}

async function balanceRow(guildId, userId) {
  await db.query("INSERT INTO balances(guild_id,user_id) VALUES($1,$2) ON CONFLICT(guild_id,user_id) DO NOTHING",[guildId,userId]);
  return (await db.query("SELECT * FROM balances WHERE guild_id=$1 AND user_id=$2",[guildId,userId])).rows[0];
}

async function giveXp(message) {
  if (!db) return;
  const key = message.guild.id + ":" + message.author.id;
  const now = Date.now();
  if ((xpCooldowns.get(key) || 0) > now) return;
  xpCooldowns.set(key, now + 60000);
  const gained = 15 + Math.floor(Math.random() * 11);
  const r = await db.query("INSERT INTO levels(guild_id,user_id,xp) VALUES($1,$2,$3) ON CONFLICT(guild_id,user_id) DO UPDATE SET xp=levels.xp+EXCLUDED.xp RETURNING xp",[message.guild.id,message.author.id,gained]);
  const xp = Number(r.rows[0].xp);
  const before = levelFor(xp - gained), after = levelFor(xp);
  if (after > before) await message.channel.send({content:`🎉 ${message.author.toString()} وصل للمستوى ${after}!`,allowedMentions:{users:[message.author.id]}}).catch(()=>{});
}

function parseTicketTopic(topic) {
  const text = topic || "";
  const owner = text.match(/ticket-owner:(\d{17,20})/)?.[1] || null;
  const claimedBy = text.match(/claimed:(\d{17,20})/)?.[1] || null;
  return { owner, claimedBy };
}

function buildTicketTopic(owner, claimedBy) {
  return "ticket-owner:" + owner + (claimedBy ? ";claimed:" + claimedBy : "");
}

async function updateStatsChannel(channel, kind, guild) {
  const members = await guild.members.fetch().catch(()=>null);
  const count = kind === "bots" ? (members ? members.filter(m=>m.user.bot).size : guild.members.cache.filter(m=>m.user.bot).size) : (guild.memberCount);
  const label = kind === "bots" ? "🤖 البوتات" : "👥 الأعضاء";
  await channel.setName(label+": "+count).catch(()=>{});
}

async function refreshStats() {
  if (!db) return;
  const r = await db.query("SELECT channel_id,guild_id,kind FROM stats_channels");
  for (const row of r.rows) {
    const guild = client.guilds.cache.get(row.guild_id);
    const channel = guild?.channels.cache.get(row.channel_id);
    if (channel) await updateStatsChannel(channel, row.kind, guild).catch(console.error);
  }
}

async function addCase(guildId, userId, moderatorId, action, reason) {
  if (!db) return;
  await db.query("INSERT INTO cases(guild_id,user_id,moderator_id,action,reason) VALUES($1,$2,$3,$4,$5)",[guildId,userId,moderatorId,action,clean(reason).slice(0,1000)]).catch(console.error);
}

async function checkBirthdays() {
  if (!db) return;
  const now = new Date();
  const day = now.getUTCDate(), month = now.getUTCMonth() + 1, year = now.getUTCFullYear();
  const r = await db.query("SELECT guild_id,user_id FROM birthdays WHERE day=$1 AND month=$2 AND (last_announced_year IS NULL OR last_announced_year<>$3)",[day,month,year]);
  for (const row of r.rows) {
    await db.query("UPDATE birthdays SET last_announced_year=$3 WHERE guild_id=$1 AND user_id=$2",[row.guild_id,row.user_id,year]);
    const guild = client.guilds.cache.get(row.guild_id);
    const channelId = process.env.BIRTHDAY_CHANNEL_ID || WELCOME_CHANNEL_ID;
    const channel = channelId && guild?.channels.cache.get(channelId);
    if (channel?.isTextBased()) await channel.send({content:"🎂 كل سنة وانت طيب يا <@"+row.user_id+">!",allowedMentions:{users:[row.user_id]}}).catch(console.error);
  }
}

async function sendTranscript(guild, channel, closedBy) {
  if (!LOG_CHANNEL_ID) return;
  const logChannel = guild.channels.cache.get(LOG_CHANNEL_ID) || await guild.channels.fetch(LOG_CHANNEL_ID).catch(()=>null);
  if (!logChannel?.isTextBased()) return;
  const fetched = await channel.messages.fetch({limit:100}).catch(()=>null);
  const messages = fetched ? [...fetched.values()].reverse() : [];
  const lines = messages.map(m => {
    const files = m.attachments.size ? " [مرفقات: " + [...m.attachments.values()].map(a=>a.url).join(", ") + "]" : "";
    return "[" + new Date(m.createdTimestamp).toISOString() + "] " + m.author.tag + ": " + (m.content || "") + files;
  });
  const file = new AttachmentBuilder(Buffer.from(lines.join("\n") || "(فاضي)", "utf8"), {name:"transcript-"+channel.name+".txt"});
  await logChannel.send({content:"📄 ترانسكريبت التكت **"+channel.name+"** — اتقفل بواسطة "+closedBy.tag,files:[file],allowedMentions:{parse:[]}}).catch(console.error);
}

function parseDurationMs(text) {
  const m=String(text||"").trim().toLowerCase().match(/^(\d+)([smhd])$/);
  if (!m) return null;
  const ms=Number(m[1])*{s:1000,m:60000,h:3600000,d:86400000}[m[2]];
  if (ms<10000 || ms>30*86400000) return null;
  return ms;
}

async function finishGiveaway(messageId, reroll=false) {
  if (!db) return [];
  const g=(await db.query("SELECT * FROM giveaways WHERE message_id=$1",[messageId])).rows[0];
  if (!g) return [];
  giveawayTimers.delete(messageId);
  if (!reroll) await db.query("UPDATE giveaways SET ended=TRUE WHERE message_id=$1",[messageId]);
  const entries=(await db.query("SELECT user_id FROM giveaway_entries WHERE message_id=$1",[messageId])).rows.map(r=>r.user_id);
  const pool=[...entries], picked=[];
  while (picked.length<Math.min(Number(g.winners),pool.length)) picked.push(pool.splice(Math.floor(Math.random()*pool.length),1)[0]);
  const channel=client.channels.cache.get(g.channel_id)||await client.channels.fetch(g.channel_id).catch(()=>null);
  if (channel?.isTextBased()) {
    const text=picked.length ? "🎉 مبروك "+picked.map(id=>"<@"+id+">").join(" ")+"! ربحتوا **"+g.prize+"**" : "🎉 الجيف أواي **"+g.prize+"** خلص ومفيش مشاركين.";
    await channel.send({content:(reroll?"🔄 إعادة السحب: ":"")+text,allowedMentions:{users:picked}}).catch(console.error);
  }
  return picked;
}

function scheduleGiveaway(row) {
  const delay=Math.max(0, Number(row.ends_at)-Date.now());
  giveawayTimers.set(row.message_id, setTimeout(()=>finishGiveaway(row.message_id).catch(console.error), delay));
}

async function postTicketPanel(channel) {
  const embed = new EmbedBuilder().setColor(0x5865F2).setTitle("Support Tickets").setDescription("Press the button below to open a private support ticket.");
  const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("ticket:create").setLabel("Create Ticket").setStyle(ButtonStyle.Primary));
  return channel.send({embeds:[embed],components:[row]});
}

async function createTicket(interaction) {
  const guild = interaction.guild;
  const STAFF_ROLE_ID = staffRoleFor(guild?.id);
  if (!guild) return interaction.reply({content:"التكتات بتتفتح جوه السيرفر بس.",flags:MessageFlags.Ephemeral});
  const old = guild.channels.cache.find(c=>parseTicketTopic(c.topic).owner === interaction.user.id);
  if (old) return interaction.reply({content:"عندك تكت مفتوح بالفعل: " + old,flags:MessageFlags.Ephemeral});
  const channel = await guild.channels.create({
    name:"ticket-" + interaction.user.username.toLowerCase().replace(/[^a-z0-9-]/g,"").slice(0,15),
    type:ChannelType.GuildText,
    topic:buildTicketTopic(interaction.user.id),
    permissionOverwrites:[
      {id:guild.roles.everyone.id,deny:[PermissionFlagsBits.ViewChannel]},
      {id:interaction.user.id,allow:[PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages,PermissionFlagsBits.ReadMessageHistory]},
      {id:client.user.id,allow:[PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages,PermissionFlagsBits.ManageChannels,PermissionFlagsBits.ReadMessageHistory]},
      ...(STAFF_ROLE_ID && guild.roles.cache.has(STAFF_ROLE_ID) ? [{id:STAFF_ROLE_ID,allow:[PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages,PermissionFlagsBits.ReadMessageHistory]}] : [])
    ]
  });
  if (db) await db.query("INSERT INTO tickets(guild_id,channel_id,user_id) VALUES($1,$2,$3) ON CONFLICT(channel_id) DO NOTHING",[guild.id,channel.id,interaction.user.id]);
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("ticket:claim").setLabel("Claim").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("ticket:close").setLabel("Close Ticket").setStyle(ButtonStyle.Danger)
  );
  const staffMention = STAFF_ROLE_ID && guild.roles.cache.has(STAFF_ROLE_ID) ? "<@&"+STAFF_ROLE_ID+"> " : "";
  await channel.send({content:staffMention + interaction.user.toString() + " أهلاً بيك في الدعم. اكتب مشكلتك هنا.",components:[row],allowedMentions:{users:[interaction.user.id],roles:STAFF_ROLE_ID?[STAFF_ROLE_ID]:[]}});
  if (STAFF_ROLE_ID && guild.roles.cache.has(STAFF_ROLE_ID)) await modLog(guild, "تكت جديد — الستاف اتمنشن", [["المستخدم",interaction.user.tag],["الروم",channel.name]]);
  await modLog(guild, "فتح تكت", [["المستخدم",interaction.user.tag],["الروم",channel.name]]);
  return interaction.reply({content:"تم فتح التكت: " + channel,flags:MessageFlags.Ephemeral});
}

async function slash(interaction) {
  const name = interaction.commandName;
  const guild = interaction.guild;
  if (name==="ping") return interaction.editReply({content:"🏓 البنج: " + client.ws.ping + "ms"});
  if (name==="help") return interaction.editReply({content:"🛠️ **الأوامر**\n**عامة:** /ping /help /userinfo /avatar /serverinfo /poll\n**إعلانات:** /announce\n**المودريشن:** /ban /kick /timeout /warn /warnings /clear\n**الرومات:** /lock /unlock /slowmode\n**الرولات:** /role-add /role-remove\n**التكتات:** /ticket-panel /ticket-add (+ زر استلام وقفل)\n**الجيف أواي:** /giveaway (مدة مثل 30m أو 2h) /giveaway-end /giveaway-reroll\n**الألعاب:** /coinflip /slots\n**الأحداث:** /event (تسجيل الحضور بالزر)\n**الرولات بالتفاعل:** /reaction-role\n**الملاحظات:** /note /notes\n**الإحصائيات:** /stats-channel\n**الاقتصاد:** /balance /daily /work /pay /shop /buy /inventory\n**عيد الميلاد:** /birthday /birthday-check\n**المودريشن:** /massban /cases\n**الليفل:** /rank /leaderboard (الـ XP بيزيد مع الكتابة)\n**الستاف:** /points /addpoints\n**الأدمن:** /say /reply /staff-role /ticket-panel /addpoints\n\nالأوتومود شغال لوحده (كلمات ممنوعة وروابط تصيد)."});
  if (name==="announce") {
    const embed=new EmbedBuilder().setColor(0xFEE75C).setTitle(clean(interaction.options.getString("title",true)).slice(0,256)).setDescription(clean(interaction.options.getString("message",true))).setFooter({text:"Announced by "+interaction.user.tag}).setTimestamp();
    await interaction.channel.send({embeds:[embed]});
    await modLog(guild,"نشر إعلان",[["الروم",interaction.channel.name],["بواسطة",interaction.user.tag],["العنوان",interaction.options.getString("title",true)]]);
    return interaction.editReply({content:"تم نشر الإعلان ✅"});
  }
  if (name==="staff-role") {
    if (!(await canControl(guild, interaction.user.id))) return interaction.editReply({content:"الأمر ده للأدمن بس."});
    if (!db) return interaction.editReply({content:NO_DB});
    const role=interaction.options.getRole("role",true);
    await db.query("INSERT INTO guild_settings(guild_id,staff_role_id) VALUES($1,$2) ON CONFLICT(guild_id) DO UPDATE SET staff_role_id=EXCLUDED.staff_role_id",[guild.id,role.id]);
    staffRoles.set(guild.id, role.id);
    await modLog(guild,"تحديد رتبة الستاف",[["الرتبة",role.name],["بواسطة",interaction.user.tag]]);
    return interaction.editReply({content:"تم تحديد رتبة الستاف: "+role.toString()+" ✅"});
  }
  if (name==="reaction-role") {
    if (!db) return interaction.editReply({content:NO_DB,flags:MessageFlags.Ephemeral});
    const messageId=interaction.options.getString("message_id",true), emoji=interaction.options.getString("emoji",true).trim();
    const role=interaction.options.getRole("role",true);
    if(!/^\d{17,20}$/.test(messageId)) return interaction.editReply({content:"ID الرسالة غلط.",flags:MessageFlags.Ephemeral});
    const target=await interaction.channel.messages.fetch(messageId).catch(()=>null);
    if(!target) return interaction.editReply({content:"الرسالة مش موجودة في الروم ده.",flags:MessageFlags.Ephemeral});
    await target.react(emoji).catch(()=>null);
    await db.query("INSERT INTO reaction_roles(guild_id,message_id,emoji,role_id) VALUES($1,$2,$3,$4) ON CONFLICT(message_id,emoji) DO UPDATE SET role_id=EXCLUDED.role_id",[guild.id,messageId,emoji,role.id]);
    return interaction.editReply({content:"تم ربط "+emoji+" بالرول "+role.name+" ✅",flags:MessageFlags.Ephemeral});
  }
  if (name==="note") {
    if (!db) return interaction.editReply({content:NO_DB,flags:MessageFlags.Ephemeral});
    const user=interaction.options.getUser("user",true), text=clean(interaction.options.getString("text",true));
    await db.query("INSERT INTO user_notes(guild_id,user_id,author_id,note) VALUES($1,$2,$3,$4)",[guild.id,user.id,interaction.user.id,text]);
    return interaction.editReply({content:"تمت إضافة الملاحظة على "+user.tag+" ✅",flags:MessageFlags.Ephemeral});
  }
  if (name==="notes") {
    if (!db) return interaction.editReply({content:NO_DB,flags:MessageFlags.Ephemeral});
    const user=interaction.options.getUser("user",true);
    const r=await db.query("SELECT id,author_id,note,created_at FROM user_notes WHERE guild_id=$1 AND user_id=$2 ORDER BY id DESC LIMIT 15",[guild.id,user.id]);
    if (!r.rows.length) return interaction.editReply({content:user.tag+" مفيش عليه ملاحظات.",flags:MessageFlags.Ephemeral});
    const lines=r.rows.map(n=>"#"+n.id+" · "+unix(n.created_at)+" · <@"+n.author_id+">: "+n.note);
    return interaction.editReply({content:clean(user.tag+" — ملاحظات:\n"+lines.join("\n")),flags:MessageFlags.Ephemeral});
  }
  if (name==="stats-channel") {
    const type=interaction.options.getString("type",true);
    const channel=await guild.channels.create({name:"👥 جاري الحساب...",type:ChannelType.GuildVoice,permissionOverwrites:[{id:guild.roles.everyone.id,deny:[PermissionFlagsBits.Connect]}]});
    await db?.query("INSERT INTO stats_channels(channel_id,guild_id,kind) VALUES($1,$2,$3)",[channel.id,guild.id,type]);
    await updateStatsChannel(channel,type,guild);
    return interaction.editReply({content:"تم إنشاء قناة الإحصائيات ✅",flags:MessageFlags.Ephemeral});
  }
  if (name==="birthday") {
    if (!db) return interaction.editReply({content:NO_DB,flags:MessageFlags.Ephemeral});
    const day=interaction.options.getInteger("day",true), month=interaction.options.getInteger("month",true);
    if (day>new Date(2024,month,0).getDate()) return interaction.editReply({content:"التاريخ ده مش موجود.",flags:MessageFlags.Ephemeral});
    await db.query("INSERT INTO birthdays(guild_id,user_id,day,month) VALUES($1,$2,$3,$4) ON CONFLICT(guild_id,user_id) DO UPDATE SET day=EXCLUDED.day, month=EXCLUDED.month, last_announced_year=NULL",[guild.id,interaction.user.id,day,month]);
    return interaction.editReply({content:"تم تسجيل عيد ميلادك: "+day+"/"+month+" 🎂",flags:MessageFlags.Ephemeral});
  }
  if (name==="birthday-check") {
    if (!db) return interaction.editReply({content:NO_DB,flags:MessageFlags.Ephemeral});
    const user=interaction.options.getUser("user",true);
    const r=await db.query("SELECT day,month FROM birthdays WHERE guild_id=$1 AND user_id=$2",[guild.id,user.id]);
    return interaction.editReply({content:r.rows[0]?user.tag+" عيد ميلاده: "+r.rows[0].day+"/"+r.rows[0].month:user.tag+" مش مسجل عيد ميلاده.",flags:MessageFlags.Ephemeral});
  }
  if (name==="shop-add") {
    if (!db) return interaction.editReply({content:NO_DB,flags:MessageFlags.Ephemeral});
    const itemName=clean(interaction.options.getString("name",true)).trim().slice(0,50), price=interaction.options.getInteger("price",true);
    await db.query("INSERT INTO shop_items(guild_id,name,price) VALUES($1,$2,$3) ON CONFLICT(guild_id,name) DO UPDATE SET price=EXCLUDED.price",[guild.id,itemName,price]);
    return interaction.editReply({content:"تم إضافة "+itemName+" للمتجر بسعر "+fmtCoins(price)+" ✅",flags:MessageFlags.Ephemeral});
  }
  if (name==="shop") {
    if (!db) return interaction.editReply({content:NO_DB});
    const r=await db.query("SELECT name,price FROM shop_items WHERE guild_id=$1 ORDER BY price ASC LIMIT 25",[guild.id]);
    if (!r.rows.length) return interaction.editReply({content:"المتجر فاضي لسه."});
    const embed=new EmbedBuilder().setColor(0x5865F2).setTitle("🛒 المتجر").setDescription(r.rows.map(i=>"• **"+i.name+"** — "+fmtCoins(i.price)).join("\n"));
    return interaction.editReply({embeds:[embed]});
  }
  if (name==="buy") {
    if (!db) return interaction.editReply({content:NO_DB,flags:MessageFlags.Ephemeral});
    const itemName=clean(interaction.options.getString("item",true)).trim();
    const item=(await db.query("SELECT name,price FROM shop_items WHERE guild_id=$1 AND name=$2",[guild.id,itemName])).rows[0];
    if (!item) return interaction.editReply({content:"العنصر ده مش موجود في المتجر.",flags:MessageFlags.Ephemeral});
    await balanceRow(guild.id,interaction.user.id);
    const paid=await db.query("UPDATE balances SET coins=coins-$3 WHERE guild_id=$1 AND user_id=$2 AND coins>=$3 RETURNING coins",[guild.id,interaction.user.id,item.price]);
    if (!paid.rows.length) return interaction.editReply({content:"رصيدك مش كفاية.",flags:MessageFlags.Ephemeral});
    await db.query("INSERT INTO user_items(guild_id,user_id,item,qty) VALUES($1,$2,$3,1) ON CONFLICT(guild_id,user_id,item) DO UPDATE SET qty=user_items.qty+1",[guild.id,interaction.user.id,item.name]);
    return interaction.editReply({content:"اشتريت **"+item.name+"** بـ "+fmtCoins(item.price)+" ✅",flags:MessageFlags.Ephemeral});
  }
  if (name==="inventory") {
    if (!db) return interaction.editReply({content:NO_DB});
    const user=interaction.options.getUser("user")||interaction.user;
    const r=await db.query("SELECT item,qty FROM user_items WHERE guild_id=$1 AND user_id=$2 AND qty>0 ORDER BY item",[guild.id,user.id]);
    if (!r.rows.length) return interaction.editReply({content:user.tag+" جرده فاضي."});
    return interaction.editReply({content:user.tag+" — جرده:\n"+r.rows.map(i=>"• "+i.item+" × "+i.qty).join("\n")});
  }
  if (name==="massban") {
    const ids=[...new Set((interaction.options.getString("ids",true).match(/\d{17,20}/g))||[])].slice(0,20);
    if (!ids.length) return interaction.editReply({content:"ما لقيتش IDs صحيحة.",flags:MessageFlags.Ephemeral});
    const reason=clean(interaction.options.getString("reason")||"Mass ban by "+interaction.user.tag).slice(0,480);
    let ok=0; const failed=[];
    for (const id of ids) {
      if (id===client.user.id || id===interaction.user.id) { failed.push(id); continue; }
      const done=await guild.bans.create(id,{reason}).then(()=>true).catch(()=>false);
      if (done) { ok++; await addCase(guild.id,id,interaction.user.id,"massban",reason); } else failed.push(id);
    }
    await modLog(guild,"حظر جماعي",[["عدد المحظورين",ok],["بواسطة",interaction.user.tag],["السبب",reason],["فشل",failed.join(", ")||"-"]]);
    return interaction.editReply({content:"تم حظر "+ok+" عضو. فشل: "+(failed.length?failed.join(", "):"لا يوجد")+" ✅",flags:MessageFlags.Ephemeral});
  }
  if (name==="cases") {
    if (!db) return interaction.editReply({content:NO_DB,flags:MessageFlags.Ephemeral});
    const user=interaction.options.getUser("user",true);
    const r=await db.query("SELECT id,action,reason,moderator_id,created_at FROM cases WHERE guild_id=$1 AND user_id=$2 ORDER BY id DESC LIMIT 15",[guild.id,user.id]);
    if (!r.rows.length) return interaction.editReply({content:user.tag+" مفيش عليه إجراءات.",flags:MessageFlags.Ephemeral});
    const lines=r.rows.map(c=>"#"+c.id+" · "+c.action+" · "+unix(c.created_at)+" · <@"+c.moderator_id+"> · "+c.reason);
    return interaction.editReply({content:clean(user.tag+" — الإجراءات:\n"+lines.join("\n")),flags:MessageFlags.Ephemeral});
  }
  if (name==="coinflip" || name==="slots") {
    if (!db) return interaction.editReply({content:NO_DB,flags:MessageFlags.Ephemeral});
    const bet=interaction.options.getInteger("amount",true);
    const row=await balanceRow(guild.id,interaction.user.id);
    if (Number(row.coins)<bet) return interaction.editReply({content:"رصيدك مش كفاية. رصيدك: "+fmtCoins(row.coins),flags:MessageFlags.Ephemeral});
    let payout=0, text="";
    if (name==="coinflip") {
      const side=interaction.options.getString("side",true), result=Math.random()<0.5?"heads":"tails";
      const label=result==="heads"?"وش":"كتابة";
      if (side===result) { payout=bet; text="🪙 طلعت **"+label+"** وكسبت "+fmtCoins(bet)+"!"; }
      else { payout=-bet; text="🪙 طلعت **"+label+"** وخسرت "+fmtCoins(bet)+"."; }
    } else {
      const symbols=["🍒","🍋","🔔","💎","7️⃣"];
      const reels=[0,1,2].map(()=>symbols[Math.floor(Math.random()*symbols.length)]);
      const line=reels.join(" | ");
      if (reels[0]===reels[1] && reels[1]===reels[2]) { payout=bet*4; text=line+"\nجاكبوت! كسبت "+fmtCoins(bet*4); }
      else if (reels[0]===reels[1] || reels[1]===reels[2] || reels[0]===reels[2]) { payout=bet; text=line+"\nتوأم! كسبت "+fmtCoins(bet); }
      else { payout=-bet; text=line+"\nخسرت "+fmtCoins(bet); }
    }
    await db.query("UPDATE balances SET coins=coins+$3 WHERE guild_id=$1 AND user_id=$2",[guild.id,interaction.user.id,payout]);
    return interaction.editReply({content:text});
  }
  if (name==="event") {
    const title=clean(interaction.options.getString("title",true)).slice(0,200);
    const minutes=interaction.options.getInteger("minutes",true);
    const startsAt=Date.now()+minutes*60000;
    const embed=new EmbedBuilder().setColor(0x3BA55D).setTitle("📅 "+title)
      .setDescription("اضغط **حضور** لو هتيجي.\n**يبدأ:** <t:"+Math.floor(startsAt/1000)+":R>")
      .setFooter({text:"المسجلين: 0"});
    const row=new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("event:rsvp").setLabel("حضور ✅").setStyle(ButtonStyle.Success));
    const message=await interaction.channel.send({embeds:[embed],components:[row]});
    events.set(message.id,{title,attendees:new Set(),channelId:interaction.channel.id});
    setTimeout(()=>{ events.delete(message.id); message.edit({components:[]}).catch(()=>{}); },minutes*60000);
    return interaction.editReply({content:"تم إنشاء الحدث ✅",});
  }
  if (name==="giveaway") {
    if (!db) return interaction.editReply({content:NO_DB,flags:MessageFlags.Ephemeral});
    const prize=clean(interaction.options.getString("prize",true)).trim().slice(0,256);
    const ms=parseDurationMs(interaction.options.getString("duration",true));
    if (!ms) return interaction.editReply({content:"المدة غلط. استخدم مثل 30s أو 10m أو 2h أو 1d (من 10 ثواني لـ 30 يوم).",flags:MessageFlags.Ephemeral});
    const winners=interaction.options.getInteger("winners")||1;
    const endsAt=Date.now()+ms;
    const embed=new EmbedBuilder().setColor(0xEB459E).setTitle("🎉 جيف أواي: "+prize)
      .setDescription("اضغط الزر عشان تدخل السحب.")
      .addFields(
        {name:"👤 المضيف",value:interaction.user.toString(),inline:true},
        {name:"🏆 الفائزين",value:String(winners),inline:true},
        {name:"⏰ ينتهي",value:"<t:"+Math.floor(endsAt/1000)+":R>",inline:true}
      );
    const row=new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("giveaway:join").setLabel("دخول 🎉").setStyle(ButtonStyle.Primary));
    const message=await interaction.channel.send({embeds:[embed],components:[row]});
    await db.query("INSERT INTO giveaways(message_id,guild_id,channel_id,host_id,prize,winners,ends_at) VALUES($1,$2,$3,$4,$5,$6,$7)",[message.id,guild.id,interaction.channel.id,interaction.user.id,prize,winners,endsAt]);
    scheduleGiveaway({message_id:message.id,ends_at:endsAt});
    await modLog(guild,"جيف أواي جديد",[["الجايزة",prize],["المدة",formatWait(ms)],["الفائزين",winners],["بواسطة",interaction.user.tag]]);
    return interaction.editReply({content:"تم بدء الجيف أواي ✅"});
  }
  if (name==="giveaway-end") {
    if (!db) return interaction.editReply({content:NO_DB,flags:MessageFlags.Ephemeral});
    const messageId=interaction.options.getString("message_id",true);
    const g=(await db.query("SELECT ended FROM giveaways WHERE message_id=$1 AND guild_id=$2",[messageId,guild.id])).rows[0];
    if (!g) return interaction.editReply({content:"الجيف أواي ده مش موجود.",flags:MessageFlags.Ephemeral});
    if (g.ended) return interaction.editReply({content:"الجيف أواي ده خلص قبل كده.",flags:MessageFlags.Ephemeral});
    clearTimeout(giveawayTimers.get(messageId));
    await finishGiveaway(messageId);
    return interaction.editReply({content:"تم إنهاء الجيف أواي ✅",flags:MessageFlags.Ephemeral});
  }
  if (name==="giveaway-reroll") {
    if (!db) return interaction.editReply({content:NO_DB,flags:MessageFlags.Ephemeral});
    const messageId=interaction.options.getString("message_id",true);
    const g=(await db.query("SELECT ended FROM giveaways WHERE message_id=$1 AND guild_id=$2",[messageId,guild.id])).rows[0];
    if (!g || !g.ended) return interaction.editReply({content:"لازم الجيف أواي يكون خلص الأول.",flags:MessageFlags.Ephemeral});
    await finishGiveaway(messageId,true);
    return interaction.editReply({content:"تمت إعادة السحب ✅",flags:MessageFlags.Ephemeral});
  }
  if (name==="lock" || name==="unlock") {
    const everyone=guild.roles.everyone.id;
    const locked=name==="lock";
    await interaction.channel.permissionOverwrites.edit(everyone,{SendMessages:locked?false:null});
    await modLog(guild,locked?"قفل روم":"فتح روم",[["الروم",interaction.channel.name],["بواسطة",interaction.user.tag]]);
    return interaction.editReply({content:locked?"🔒 الروم اتقفل.":"🔓 الروم اتفتح."});
  }
  if (name==="slowmode") {
    const seconds=interaction.options.getInteger("seconds",true);
    await interaction.channel.setRateLimitPerUser(seconds,"Slowmode via command");
    return interaction.editReply({content:seconds?"⏱️ السلو مود اتحط على "+seconds+" ثانية.":"⏱️ السلو مود اتلغى."});
  }
  if (name==="serverinfo") {
    const embed=new EmbedBuilder().setColor(0x57F287).setTitle(guild.name)
      .addFields(
        {name:"الـ ID",value:guild.id,inline:true},
        {name:"الأعضاء",value:String(guild.memberCount),inline:true},
        {name:"تاريخ الإنشاء",value:unix(guild.createdAt),inline:true},
        {name:"الرومات",value:String(guild.channels.cache.size),inline:true},
        {name:"الرولات",value:String(guild.roles.cache.size),inline:true},
        {name:"المالك",value:"<@"+guild.ownerId+">",inline:true}
      );
    const icon=guild.iconURL();
    if(icon) embed.setThumbnail(icon);
    return interaction.editReply({embeds:[embed]});
  }
  if (name==="avatar") {
    const user=interaction.options.getUser("user")||interaction.user;
    const embed=new EmbedBuilder().setColor(0x5865F2).setTitle("صورة "+user.tag).setImage(user.displayAvatarURL({size:1024}));
    return interaction.editReply({embeds:[embed]});
  }
  if (name==="poll") {
    const options=["option1","option2","option3"].map(k=>interaction.options.getString(k)).filter(Boolean);
    const numbers=["1️⃣","2️⃣","3️⃣"];
    const embed=new EmbedBuilder().setColor(0x5865F2).setTitle("📊 "+clean(interaction.options.getString("question",true)).slice(0,256))
      .setDescription(options.map((o,i)=>numbers[i]+" "+o).join("\n")).setFooter({text:"اتعمل بواسطة "+interaction.user.tag});
    const poll=await interaction.channel.send({embeds:[embed]});
    for(let i=0;i<options.length;i++) await poll.react(numbers[i]).catch(()=>{});
    return interaction.editReply({content:"تم نشر التصويت ✅"});
  }
  if (name==="role-add" || name==="role-remove") {
    const user=interaction.options.getUser("user",true), role=interaction.options.getRole("role",true);
    const target=await guild.members.fetch(user.id).catch(()=>null);
    if(!target) return interaction.editReply({content:"العضو ده مش موجود في السيرفر."});
    if(role.managed || role.position>=guild.members.me.roles.highest.position) return interaction.editReply({content:"مش قادر أدي الرول ده. رولي لازم يكون أعلى منه."});
    if(name==="role-add") await target.roles.add(role,"Via command");
    else await target.roles.remove(role,"Via command");
    await modLog(guild,name==="role-add"?"إعطاء رول":"شيل رول",[["العضو",user.tag],["الرول",role.name],["بواسطة",interaction.user.tag]]);
    return interaction.editReply({content:(name==="role-add"?"اتعطى ":"اتشال ")+"الرول "+role.name+" "+(name==="role-add"?"لـ ":"من ")+user.tag+" ✅"});
  }
  if (["balance","daily","work","pay","rank","leaderboard"].includes(name) && !db) return interaction.editReply({content:NO_DB});
  if (name==="balance") {
    const user=interaction.options.getUser("user")||interaction.user;
    const row=await balanceRow(guild.id,user.id);
    return interaction.editReply({content:user.tag+" رصيده: "+fmtCoins(row.coins)});
  }
  if (name==="daily") {
    const row=await balanceRow(guild.id,interaction.user.id);
    const wait=(row.last_daily?new Date(row.last_daily).getTime():0)+86400000-Date.now();
    if (wait>0) return interaction.editReply({content:"استنى "+formatWait(wait)+" عشان تاخد الـ daily تاني."});
    await db.query("UPDATE balances SET coins=coins+500, last_daily=NOW() WHERE guild_id=$1 AND user_id=$2",[guild.id,interaction.user.id]);
    return interaction.editReply({content:"🎁 خدت 500 🪙 الـ daily!"});
  }
  if (name==="work") {
    const row=await balanceRow(guild.id,interaction.user.id);
    const wait=(row.last_work?new Date(row.last_work).getTime():0)+3600000-Date.now();
    if (wait>0) return interaction.editReply({content:"لسه تعبان، استنى "+formatWait(wait)+"."});
    const earned=50+Math.floor(Math.random()*151);
    const jobs=["صلّحت عربية","عملت دليفري","بعت حاجات في السوق","ساعدت في مطبخ مطعم"];
    const job=jobs[Math.floor(Math.random()*jobs.length)];
    await db.query("UPDATE balances SET coins=coins+$3, last_work=NOW() WHERE guild_id=$1 AND user_id=$2",[guild.id,interaction.user.id,earned]);
    return interaction.editReply({content:"💼 "+job+" وكسبت "+fmtCoins(earned)+"."});
  }
  if (name==="pay") {
    const target=interaction.options.getUser("user",true), amount=interaction.options.getInteger("amount",true);
    if (target.id===interaction.user.id || target.bot) return interaction.editReply({content:"مينفعش تدي فلوس للشخص ده."});
    await balanceRow(guild.id,interaction.user.id); await balanceRow(guild.id,target.id);
    const taken=await db.query("UPDATE balances SET coins=coins-$3 WHERE guild_id=$1 AND user_id=$2 AND coins>=$3 RETURNING coins",[guild.id,interaction.user.id,amount]);
    if (!taken.rows.length) return interaction.editReply({content:"رصيدك مش كفاية."});
    await db.query("UPDATE balances SET coins=coins+$3 WHERE guild_id=$1 AND user_id=$2",[guild.id,target.id,amount]);
    return interaction.editReply({content:"💸 ادّيت "+fmtCoins(amount)+" لـ "+target.tag+"."});
  }
  if (name==="rank") {
    const user=interaction.options.getUser("user")||interaction.user;
    const r=await db.query("SELECT xp FROM levels WHERE guild_id=$1 AND user_id=$2",[guild.id,user.id]);
    const xp=Number(r.rows[0]?.xp||0), level=levelFor(xp), next=levelStartXp(level+1);
    return interaction.editReply({content:user.tag+" — المستوى "+level+" · XP "+xp+" (باقي "+(next-xp)+" للمستوى "+(level+1)+")"});
  }
  if (name==="leaderboard") {
    const r=await db.query("SELECT user_id,xp FROM levels WHERE guild_id=$1 ORDER BY xp DESC LIMIT 10",[guild.id]);
    if (!r.rows.length) return interaction.editReply({content:"مفيش بيانات لسه."});
    const lines=r.rows.map((x,i)=>(i+1)+". <@"+x.user_id+"> — المستوى "+levelFor(x.xp)+" · "+x.xp+" XP");
    const embed=new EmbedBuilder().setColor(0xFEE75C).setTitle("🏆 أعلى الأعضاء").setDescription(lines.join("\n"));
    return interaction.editReply({embeds:[embed]});
  }
  if (name==="ticket-add") {
    if(!interaction.channel.topic?.startsWith("ticket-owner:")) return interaction.editReply({content:"الأمر ده بيتستخدم جوه روم تكت بس."});
    const user=interaction.options.getUser("user",true);
    await interaction.channel.permissionOverwrites.edit(user.id,{ViewChannel:true,SendMessages:true,ReadMessageHistory:true});
    await modLog(guild,"إضافة عضو لتكت",[["الروم",interaction.channel.name],["العضو",user.tag],["بواسطة",interaction.user.tag]]);
    return interaction.editReply({content:user.tag+" اتضاف للتكت ✅"});
  }
  if (name==="userinfo") {
    const user=interaction.options.getUser("user")||interaction.user;
    const member=guild ? await guild.members.fetch(user.id).catch(()=>null) : null;
    const lines=[user.tag,"الـ ID: "+user.id,"تاريخ إنشاء الحساب: "+unix(user.createdAt)];
    lines.push(member?.joinedAt ? "تاريخ الدخول للسيرفر: "+unix(member.joinedAt) : "مش عضو في السيرفر.");
    return interaction.editReply({content:clean(lines.join("\n"))});
  }
  if (name==="say") {
    if (!(await canControl(guild, interaction.user.id))) return interaction.editReply({content:"ملكش صلاحية تستخدم الأمر ده."});
    const msg=clean(interaction.options.getString("message",true)), user=interaction.options.getUser("user"), count=interaction.options.getInteger("count")||1;
    await interaction.editReply({content:"جاري الإرسال..."});
    for(let i=0;i<count;i++) await interaction.channel.send({content:(user?user.toString()+" ":"")+msg,allowedMentions:{users:user?[user.id]:[]}});
    return interaction.editReply("تم ✅");
  }
  if (name==="reply") {
    if (!(await canControl(guild, interaction.user.id))) return interaction.editReply({content:"ملكش صلاحية تستخدم الأمر ده."});
    const id=interaction.options.getString("message_id",true);
    if(!/^\d{17,20}$/.test(id)) return interaction.editReply({content:"ID الرسالة غلط."});
    const target=await interaction.channel.messages.fetch(id).catch(()=>null);
    if(!target) return interaction.editReply({content:"الرسالة مش موجودة في الروم ده."});
    await target.reply({content:clean(interaction.options.getString("message",true)),allowedMentions:{repliedUser:false}});
    return interaction.editReply({content:"تم إرسال الرد ✅"});
  }
  if(["ban","kick","timeout"].includes(name)) {
    const user=interaction.options.getUser("user",true);
    const target=await guild.members.fetch(user.id).catch(()=>null);
    const actor=await guild.members.fetch(interaction.user.id);
    const reason=clean(interaction.options.getString("reason")||"عمل بواسطة "+interaction.user.tag);
    const minutes=name==="timeout"?interaction.options.getInteger("minutes",true):0;
    const error=await moderate(name,actor,target,reason,minutes,interaction.channel);
    return interaction.editReply({content:error||"تم تنفيذ "+ACTION_AR[name]+" على "+user.tag+" ✅"});
  }
  if(name==="warn") {
    if(!db) return interaction.editReply({content:NO_DB});
    const user=interaction.options.getUser("user",true), reason=clean(interaction.options.getString("reason",true));
    if(user.id===interaction.user.id || user.bot) return interaction.editReply({content:"مينفعش تحذر الهدف ده."});
    const result=await warnMember(interaction.channel,guild,user,interaction.user,reason);
    return interaction.editReply({content:result});
  }
  if(name==="warnings") {
    if(!db) return interaction.editReply({content:NO_DB});
    const user=interaction.options.getUser("user",true);
    return interaction.editReply({content:await listWarnings(guild,user)});
  }
  if(name==="clear") {
    const deleted=await interaction.channel.bulkDelete(interaction.options.getInteger("amount",true),true);
    await modLog(guild,"مسح رسايل",[["الروم",interaction.channel.name],["المودريتور",interaction.user.tag],["المحذوف",deleted.size]]);
    return interaction.editReply({content:"تم مسح "+deleted.size+" رسالة. الرسايل الأقدم من 14 يوم بتتجاهل."});
  }
  if(name==="ticket-panel") {
    await postTicketPanel(interaction.channel);
    return interaction.editReply({content:"تم نشر لوحة التكتات ✅"});
  }
  if(name==="points") {
    if(!db) return interaction.editReply({content:NO_DB});
    const user=interaction.options.getUser("user")||interaction.user;
    const r=await db.query("SELECT points FROM staff_points WHERE guild_id=$1 AND user_id=$2",[guild.id,user.id]);
    return interaction.editReply({content:user.tag+" عنده "+(r.rows[0]?.points||0)+" نقطة."});
  }
  if(name==="addpoints") {
    if(!db) return interaction.editReply({content:NO_DB});
    const user=interaction.options.getUser("user",true), amount=interaction.options.getInteger("amount",true);
    const r=await db.query("INSERT INTO staff_points(guild_id,user_id,points) VALUES($1,$2,$3) ON CONFLICT(guild_id,user_id) DO UPDATE SET points=staff_points.points+EXCLUDED.points RETURNING points",[guild.id,user.id,amount]);
    await modLog(guild,"إضافة نقاط ستاف",[["الستاف",user.tag],["بواسطة",interaction.user.tag],["المضاف",amount],["الإجمالي",r.rows[0].points]]);
    return interaction.editReply({content:"تم إضافة "+amount+" نقطة لـ "+user.tag+". الإجمالي: "+r.rows[0].points});
  }
}

function prefixHelp() {
  const shortcuts = Object.entries(ALIASES).map(([short, full]) => `${PREFIX}${short} = ${full}`).join("، ");
  return `الأوامر: ${PREFIX}ping، ${PREFIX}help، ${PREFIX}say، ${PREFIX}reply، ${PREFIX}ban، ${PREFIX}kick، ${PREFIX}timeout @عضو [دقايق] [سبب]، ${PREFIX}warn @عضو [سبب]، ${PREFIX}warnings @عضو، ${PREFIX}clear\nالاختصارات: ${shortcuts}`;
}

async function prefix(message) {
  if(message.author.bot || !message.guild || !message.content.startsWith(PREFIX)) return;
  const args=message.content.slice(PREFIX.length).trim().split(/\s+/), typed=(args.shift()||"").toLowerCase(), member=message.member;
  const name=ALIASES[typed]||typed;
  const guild=message.guild;
  if(name==="ping") return message.reply("🏓 البنج: "+client.ws.ping+"ms");
  if(name==="help") return message.reply(prefixHelp());
  if(name==="say") {
    if(!(await canControl(guild,message.author.id))) return message.reply("ملكش صلاحية تستخدم الأمر ده.");
    const text=args.join(" ").trim();
    if(!text) return message.reply("الاستخدام: "+PREFIX+"say الرسالة");
    return message.channel.send({content:clean(text),allowedMentions:{parse:[]}});
  }
  if(name==="reply") {
    if(!(await canControl(guild,message.author.id))) return message.reply("ملكش صلاحية تستخدم الأمر ده.");
    const id=args.shift(), text=args.join(" ");
    if(!id || !/^\d{17,20}$/.test(id) || !text) return message.reply("الاستخدام: "+PREFIX+"reply ID_الرسالة النص");
    const target=await message.channel.messages.fetch(id).catch(()=>null);
    if(!target) return message.reply("الرسالة مش موجودة في الروم ده.");
    return target.reply({content:clean(text),allowedMentions:{repliedUser:false}});
  }
  if(name==="clear") {
    if(!member.permissions.has(PermissionFlagsBits.ManageMessages)) return message.reply("ملكش صلاحية تمسح الرسايل.");
    const n=Number(args[0]); if(!Number.isInteger(n)||n<1||n>100) return message.reply("الاستخدام: "+PREFIX+"clear 1-100");
    const result=await message.channel.bulkDelete(n,true);
    await modLog(guild,"مسح رسايل",[["الروم",message.channel.name],["المودريتور",message.author.tag],["المحذوف",result.size]]);
    return message.reply("تم مسح "+result.size+" رسالة.");
  }
  if(["ban","kick","timeout"].includes(name)) {
    const permission=name==="ban"?PermissionFlagsBits.BanMembers:name==="kick"?PermissionFlagsBits.KickMembers:PermissionFlagsBits.ModerateMembers;
    if(!member.permissions.has(permission)) return message.reply("ملكش صلاحية تعمل كده.");
    const user=message.mentions.users.first(); if(!user) return message.reply("منشن العضو الأول.");
    const target=await guild.members.fetch(user.id).catch(()=>null);
    let minutes=0, reasonArgs=args.slice(1);
    if(name==="timeout") {
      minutes=Number(args[1]);
      if(!Number.isInteger(minutes)||minutes<1||minutes>40320) return message.reply("الاستخدام: "+PREFIX+"timeout @عضو الدقايق [سبب] (من 1 لـ 40320)");
      reasonArgs=args.slice(2);
    }
    const reason=clean(reasonArgs.join(" ")||"عملها "+message.author.tag);
    const error=await moderate(name,member,target,reason,minutes,message.channel);
    return error?message.reply(error):undefined;
  }
  if(name==="warn") {
    if(!member.permissions.has(PermissionFlagsBits.ModerateMembers)) return message.reply("ملكش صلاحية تحذر.");
    if(!db) return message.reply(NO_DB);
    const user=message.mentions.users.first(); if(!user) return message.reply("منشن العضو الأول.");
    const reason=clean(args.slice(1).join(" "));
    if(!reason) return message.reply("الاستخدام: "+PREFIX+"warn @عضو السبب");
    if(user.id===message.author.id || user.bot) return message.reply("مينفعش تحذر الهدف ده.");
    return message.reply(await warnMember(message.channel,guild,user,message.author,reason));
  }
  if(name==="warnings") {
    if(!member.permissions.has(PermissionFlagsBits.ModerateMembers)) return message.reply("ملكش صلاحية تشوف التحذيرات.");
    if(!db) return message.reply(NO_DB);
    const user=message.mentions.users.first(); if(!user) return message.reply("منشن العضو الأول.");
    return message.reply(await listWarnings(guild,user));
  }
}

client.once(Events.ClientReady, async ready=>{
  console.log("Logged in as "+ready.user.tag);
  try { await registerCommands(); console.log("Slash commands registered."); }
  catch(error) { console.error("Command registration failed:",error); }
});
client.on(Events.InteractionCreate,async interaction=>{
  console.log("Interaction received:", interaction.commandName || interaction.customId || interaction.type);
  try {
    if(interaction.isChatInputCommand()) {
      await interaction.deferReply({flags:EPHEMERAL_COMMANDS.has(interaction.commandName)?MessageFlags.Ephemeral:undefined});
      await slash(interaction);
    }
    if(interaction.isButton() && interaction.customId==="ticket:create") await createTicket(interaction);
    if(interaction.isButton() && interaction.customId==="event:rsvp") {
      const ev=events.get(interaction.message.id);
      if(!ev) return interaction.reply({content:"الحدث ده خلص أو مش موجود.",flags:MessageFlags.Ephemeral});
      if(ev.attendees.has(interaction.user.id)) { ev.attendees.delete(interaction.user.id); return interaction.reply({content:"شيلت حضورك من الحدث.",flags:MessageFlags.Ephemeral}); }
      ev.attendees.add(interaction.user.id);
      return interaction.reply({content:"تم تسجيل حضورك ✅ (العدد: "+ev.attendees.size+")",flags:MessageFlags.Ephemeral});
    }
    if(interaction.isButton() && interaction.customId==="giveaway:join") {
      if(!db) return interaction.reply({content:NO_DB,flags:MessageFlags.Ephemeral});
      const g=(await db.query("SELECT ended FROM giveaways WHERE message_id=$1",[interaction.message.id])).rows[0];
      if(!g || g.ended) return interaction.reply({content:"الجيف أواي ده خلص.",flags:MessageFlags.Ephemeral});
      const left=await db.query("DELETE FROM giveaway_entries WHERE message_id=$1 AND user_id=$2 RETURNING user_id",[interaction.message.id,interaction.user.id]);
      if(left.rows.length) return interaction.reply({content:"خرجت من السحب.",flags:MessageFlags.Ephemeral});
      await db.query("INSERT INTO giveaway_entries(message_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING",[interaction.message.id,interaction.user.id]);
      const c=await db.query("SELECT COUNT(*)::int AS c FROM giveaway_entries WHERE message_id=$1",[interaction.message.id]);
      return interaction.reply({content:"دخلت السحب 🎉 (المشاركين: "+c.rows[0].c+")",flags:MessageFlags.Ephemeral});
    }
    if(interaction.isButton() && interaction.customId==="ticket:claim") {
      const staff=await interaction.guild.members.fetch(interaction.user.id).catch(()=>null);
      if(!isStaff(staff))
        return interaction.reply({content:"بس المودريتورز يقدروا يستلموا التكتات.",flags:MessageFlags.Ephemeral});
      const ticket=parseTicketTopic(interaction.channel.topic);
      if(!ticket.owner) return interaction.reply({content:"الروم ده مش تكت.",flags:MessageFlags.Ephemeral});
      if(ticket.claimedBy) return interaction.reply({content:"التكت ده متستلم بالفعل بواسطة <@"+ticket.claimedBy+">.",flags:MessageFlags.Ephemeral});
      await interaction.channel.setTopic(buildTicketTopic(ticket.owner, interaction.user.id));
      await modLog(interaction.guild,"استلام تكت",[["الروم",interaction.channel.name],["الستاف",interaction.user.tag]]);
      return interaction.reply({content:"🎫 التكت اتستلم بواسطة "+interaction.user.toString()+". ✅"});
    }
    if(interaction.isButton() && interaction.customId==="ticket:close") {
      const channel=interaction.channel, owner=parseTicketTopic(channel.topic).owner;
      if(!owner) return interaction.reply({content:"الروم ده مش تكت.",flags:MessageFlags.Ephemeral});
      const staff=await interaction.guild.members.fetch(interaction.user.id).catch(()=>null);
      if(owner!==interaction.user.id && !isStaff(staff))
        return interaction.reply({content:"بس صاحب التكت أو مود يقدر يقفل التكت ده.",flags:MessageFlags.Ephemeral});
      if(db) await db.query("UPDATE tickets SET status='closed' WHERE channel_id=$1",[channel.id]);
      await modLog(interaction.guild,"قفل تكت",[["الروم",channel.name],["قفله",interaction.user.tag]]);
      await sendTranscript(interaction.guild,channel,interaction.user).catch(console.error);
      await interaction.reply({content:"تم قفل التكت. الروم هيتمسح خلال 5 ثواني."});
      setTimeout(()=>channel.delete("قفل تكت").catch(()=>{}),5000);
    }
  } catch(error) {
    console.error(error);
    if(interaction.isRepliable()) {
      const content="❌ حصل خطأ أثناء تنفيذ الأمر. جرّب مرة أخرى، ولو اتكرر راجع Logs.";
      if(interaction.deferred) await interaction.editReply({content}).catch(()=>{});
      else if(interaction.replied) await interaction.followUp({content,flags:MessageFlags.Ephemeral}).catch(()=>{});
      else await interaction.reply({content,flags:MessageFlags.Ephemeral}).catch(()=>{});
    }
  }
});
client.on(Events.MessageCreate,message=>{
  automod(message).catch(console.error);
  if(message.guild && !message.author.bot) giveXp(message).catch(console.error);
  prefix(message).catch(console.error);
});
async function handleReactionRole(reaction, user, add) {
  if (user.bot || !db) return;
  if (reaction.partial) await reaction.fetch().catch(()=>null);
  const emoji = reaction.emoji.id ? reaction.emoji.toString() : reaction.emoji.name;
  const r = await db.query("SELECT role_id FROM reaction_roles WHERE message_id=$1 AND emoji=$2",[reaction.message.id, emoji]);
  if (!r.rows.length) return;
  const member = await reaction.message.guild.members.fetch(user.id).catch(()=>null);
  if (!member) return;
  if (add) await member.roles.add(r.rows[0].role_id).catch(console.error);
  else await member.roles.remove(r.rows[0].role_id).catch(console.error);
}
client.on(Events.MessageReactionAdd,(reaction,user)=>handleReactionRole(reaction,user,true).catch(console.error));
client.on(Events.MessageReactionRemove,(reaction,user)=>handleReactionRole(reaction,user,false).catch(console.error));
client.on(Events.MessageDelete,message=>{
  if(!message.guild || message.author?.bot) return;
  modLog(message.guild,"رسالة اتمسحت",[["الكاتب",message.author?.tag],["الروم",message.channel?.name],["المحتوى",message.content]]).catch(console.error);
});
client.on(Events.GuildMemberAdd,async member=>{
  const channel=WELCOME_CHANNEL_ID && member.guild.channels.cache.get(WELCOME_CHANNEL_ID);
  if(channel?.isTextBased()) {
    const embed=new EmbedBuilder().setColor(0x57F287).setTitle("أهلاً بيك في "+member.guild.name+"! 🎉")
      .setDescription(member.toString()+" انضم للسيرفر. إحنا دلوقتي "+member.guild.memberCount+" عضو.")
      .setTimestamp();
    const avatar=member.user.displayAvatarURL();
    if(avatar) embed.setThumbnail(avatar);
    channel.send({embeds:[embed],allowedMentions:{users:[member.id]}}).catch(console.error);
  }
  if(AUTOROLE_ID) await member.roles.add(AUTOROLE_ID,"Autorole").catch(console.error);
});
process.on("unhandledRejection",error=>console.error("Unhandled rejection:",error));

async function shutdown(signal) {
  console.log("Shutting down ("+signal+")...");
  try { client.destroy(); if(db) await db.end(); } finally { process.exit(0); }
}
process.on("SIGTERM",()=>shutdown("SIGTERM"));
process.on("SIGINT",()=>shutdown("SIGINT"));

setInterval(()=>refreshStats().catch(console.error), 10*60000);
setInterval(()=>checkBirthdays().catch(console.error), 60*60000);
(async()=>{
  await setupDb();
  await client.login(TOKEN);
  if (db) {
    const active=await db.query("SELECT message_id,ends_at FROM giveaways WHERE ended=FALSE");
    active.rows.forEach(scheduleGiveaway);
  }
})().catch(error=>{console.error("Startup failed:",error);process.exit(1);});
