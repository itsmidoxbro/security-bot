require("dotenv").config();
const { Client, GatewayIntentBits, Partials, REST, Routes, SlashCommandBuilder, PermissionFlagsBits, ChannelType, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, Events } = require("discord.js");
const { Pool } = require("pg");

const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.DISCORD_CLIENT_ID;
const GUILD_ID = process.env.DISCORD_GUILD_ID;
const OWNER_ID = process.env.OWNER_ID || "1446467789643579556";
const PREFIX = process.env.PREFIX || "!";
const DATABASE_URL = process.env.DATABASE_URL;

if (!TOKEN || !CLIENT_ID) throw new Error("Set DISCORD_TOKEN and DISCORD_CLIENT_ID in Hostless environment variables.");

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
  partials: [Partials.Channel, Partials.Message, Partials.GuildMember]
});
const db = DATABASE_URL ? new Pool({ connectionString: DATABASE_URL }) : null;
const ownerOnly = id => id === OWNER_ID;
const clean = value => String(value || "").slice(0, 1900);

async function setupDb() {
  if (!db) return;
  await db.query("CREATE TABLE IF NOT EXISTS tickets (id BIGSERIAL PRIMARY KEY, guild_id TEXT NOT NULL, channel_id TEXT UNIQUE NOT NULL, user_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at TIMESTAMPTZ DEFAULT NOW())");
  await db.query("CREATE TABLE IF NOT EXISTS staff_points (guild_id TEXT NOT NULL, user_id TEXT NOT NULL, points INTEGER NOT NULL DEFAULT 0 CHECK(points >= 0), PRIMARY KEY(guild_id,user_id))");
}

const commands = [
  new SlashCommandBuilder().setName("ping").setDescription("Check bot latency"),
  new SlashCommandBuilder().setName("help").setDescription("Show commands"),
  new SlashCommandBuilder().setName("say").setDescription("Send a message (owner only)").addStringOption(o=>o.setName("message").setDescription("Message").setRequired(true)).addUserOption(o=>o.setName("user").setDescription("Optional mention")).addIntegerOption(o=>o.setName("count").setDescription("Repeat 1-20").setMinValue(1).setMaxValue(20)),
  new SlashCommandBuilder().setName("reply").setDescription("Reply to a message ID (owner only)").addStringOption(o=>o.setName("message_id").setDescription("Message ID").setRequired(true)).addStringOption(o=>o.setName("message").setDescription("Reply text").setRequired(true)),
  new SlashCommandBuilder().setName("ban").setDescription("Ban a member").setDefaultMemberPermissions(PermissionFlagsBits.BanMembers).addUserOption(o=>o.setName("user").setDescription("Member").setRequired(true)).addStringOption(o=>o.setName("reason").setDescription("Reason")),
  new SlashCommandBuilder().setName("kick").setDescription("Kick a member").setDefaultMemberPermissions(PermissionFlagsBits.KickMembers).addUserOption(o=>o.setName("user").setDescription("Member").setRequired(true)).addStringOption(o=>o.setName("reason").setDescription("Reason")),
  new SlashCommandBuilder().setName("timeout").setDescription("Timeout a member").setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers).addUserOption(o=>o.setName("user").setDescription("Member").setRequired(true)).addIntegerOption(o=>o.setName("minutes").setDescription("Minutes").setRequired(true).setMinValue(1).setMaxValue(40320)).addStringOption(o=>o.setName("reason").setDescription("Reason")),
  new SlashCommandBuilder().setName("clear").setDescription("Delete 1-100 recent messages").setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages).addIntegerOption(o=>o.setName("amount").setDescription("Amount").setRequired(true).setMinValue(1).setMaxValue(100)),
  new SlashCommandBuilder().setName("ticket-panel").setDescription("Post the ticket panel").setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder().setName("points").setDescription("View staff points").addUserOption(o=>o.setName("user").setDescription("Staff member")),
  new SlashCommandBuilder().setName("addpoints").setDescription("Add staff points").setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild).addUserOption(o=>o.setName("user").setDescription("Staff member").setRequired(true)).addIntegerOption(o=>o.setName("amount").setDescription("Points").setRequired(true).setMinValue(1).setMaxValue(1000))
].map(x=>x.toJSON());

async function registerCommands() {
  const rest = new REST({version:"10"}).setToken(TOKEN);
  const route = GUILD_ID ? Routes.applicationGuildCommands(CLIENT_ID,GUILD_ID) : Routes.applicationCommands(CLIENT_ID);
  await rest.put(route,{body:commands});
}

async function postTicketPanel(channel) {
  const embed = new EmbedBuilder().setColor(0x5865F2).setTitle("Support Tickets").setDescription("Press the button below to open a private support ticket.");
  const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("ticket:create").setLabel("Create Ticket").setStyle(ButtonStyle.Primary));
  return channel.send({embeds:[embed],components:[row]});
}

async function createTicket(interaction) {
  const guild = interaction.guild;
  if (!guild) return interaction.reply({content:"Use tickets inside a server.",flags:MessageFlags.Ephemeral});
  const old = guild.channels.cache.find(c=>c.topic === "ticket-owner:" + interaction.user.id);
  if (old) return interaction.reply({content:"You already have a ticket: " + old,flags:MessageFlags.Ephemeral});
  const channel = await guild.channels.create({
    name:"ticket-" + interaction.user.username.toLowerCase().replace(/[^a-z0-9-]/g,"").slice(0,15),
    type:ChannelType.GuildText,
    topic:"ticket-owner:" + interaction.user.id,
    permissionOverwrites:[
      {id:guild.roles.everyone.id,deny:[PermissionFlagsBits.ViewChannel]},
      {id:interaction.user.id,allow:[PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages,PermissionFlagsBits.ReadMessageHistory]},
      {id:client.user.id,allow:[PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages,PermissionFlagsBits.ManageChannels,PermissionFlagsBits.ReadMessageHistory]}
    ]
  });
  if (db) await db.query("INSERT INTO tickets(guild_id,channel_id,user_id) VALUES($1,$2,$3) ON CONFLICT(channel_id) DO NOTHING",[guild.id,channel.id,interaction.user.id]);
  const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("ticket:close").setLabel("Close Ticket").setStyle(ButtonStyle.Danger));
  await channel.send({content:interaction.user.toString() + " Thanks for contacting support. Describe your issue here.",components:[row]});
  return interaction.reply({content:"Ticket created: " + channel,flags:MessageFlags.Ephemeral});
}

async function slash(interaction) {
  const name = interaction.commandName;
  if (name==="ping") return interaction.editReply({content:"Pong! " + client.ws.ping + "ms",flags:MessageFlags.Ephemeral});
  if (name==="help") return interaction.editReply({content:"General: /ping /help /points\nOwner: /say /reply\nModeration: /ban /kick /timeout /clear\nTickets: /ticket-panel\nStaff: /points /addpoints",flags:MessageFlags.Ephemeral});
  if (name==="say") {
    if (!ownerOnly(interaction.user.id)) return interaction.editReply({content:"You are not allowed to use this command.",flags:MessageFlags.Ephemeral});
    const msg=clean(interaction.options.getString("message",true)), user=interaction.options.getUser("user"), count=interaction.options.getInteger("count")||1;
    await interaction.editReply({content:"Sending...",flags:MessageFlags.Ephemeral});
    for(let i=0;i<count;i++) await interaction.channel.send({content:(user?user.toString()+" ":"")+msg,allowedMentions:{users:user?[user.id]:[]}});
    return interaction.editReply("Done.");
  }
  if (name==="reply") {
    if (!ownerOnly(interaction.user.id)) return interaction.editReply({content:"You are not allowed to use this command.",flags:MessageFlags.Ephemeral});
    const id=interaction.options.getString("message_id",true);
    if(!/^\d{17,20}$/.test(id)) return interaction.editReply({content:"Invalid message ID.",flags:MessageFlags.Ephemeral});
    const target=await interaction.channel.messages.fetch(id).catch(()=>null);
    if(!target) return interaction.editReply({content:"Message not found in this channel.",flags:MessageFlags.Ephemeral});
    await target.reply({content:clean(interaction.options.getString("message",true)),allowedMentions:{repliedUser:false}});
    return interaction.editReply({content:"Reply sent.",flags:MessageFlags.Ephemeral});
  }
  if(["ban","kick","timeout"].includes(name)) {
    const user=interaction.options.getUser("user",true);
    const member=await interaction.guild.members.fetch(user.id).catch(()=>null);
    if(!member) return interaction.editReply({content:"Member not found.",flags:MessageFlags.Ephemeral});
    if(user.id===interaction.user.id || user.id===client.user.id) return interaction.editReply({content:"Invalid target.",flags:MessageFlags.Ephemeral});
    const reason=clean(interaction.options.getString("reason")||"Action by "+interaction.user.tag);
    if(name==="ban") await member.ban({reason});
    if(name==="kick") await member.kick(reason);
    if(name==="timeout") await member.timeout(interaction.options.getInteger("minutes",true)*60000,reason);
    return interaction.editReply({content:name+" completed for "+user.tag,flags:MessageFlags.Ephemeral});
  }
  if(name==="clear") {
    const deleted=await interaction.channel.bulkDelete(interaction.options.getInteger("amount",true),true);
    return interaction.editReply({content:"Deleted "+deleted.size+" messages. Messages older than 14 days are skipped.",flags:MessageFlags.Ephemeral});
  }
  if(name==="ticket-panel") {
    await postTicketPanel(interaction.channel);
    return interaction.editReply({content:"Ticket panel posted.",flags:MessageFlags.Ephemeral});
  }
  if(name==="points") {
    if(!db) return interaction.editReply({content:"Configure DATABASE_URL (PostgreSQL) to enable staff points.",flags:MessageFlags.Ephemeral});
    const user=interaction.options.getUser("user")||interaction.user;
    const r=await db.query("SELECT points FROM staff_points WHERE guild_id=$1 AND user_id=$2",[interaction.guildId,user.id]);
    return interaction.editReply({content:user.tag+" has "+(r.rows[0]?.points||0)+" points.",flags:MessageFlags.Ephemeral});
  }
  if(name==="addpoints") {
    if(!db) return interaction.editReply({content:"Configure DATABASE_URL (PostgreSQL) to enable staff points.",flags:MessageFlags.Ephemeral});
    const user=interaction.options.getUser("user",true), amount=interaction.options.getInteger("amount",true);
    const r=await db.query("INSERT INTO staff_points(guild_id,user_id,points) VALUES($1,$2,$3) ON CONFLICT(guild_id,user_id) DO UPDATE SET points=staff_points.points+EXCLUDED.points RETURNING points",[interaction.guildId,user.id,amount]);
    return interaction.editReply({content:"Added "+amount+" points to "+user.tag+". Total: "+r.rows[0].points,flags:MessageFlags.Ephemeral});
  }
}

async function prefix(message) {
  if(message.author.bot || !message.guild || !message.content.startsWith(PREFIX)) return;
  const args=message.content.slice(PREFIX.length).trim().split(/\s+/), name=(args.shift()||"").toLowerCase(), member=message.member;
  if(name==="ping") return message.reply("Pong! "+client.ws.ping+"ms");
  if(name==="help") return message.reply("Commands: ping, help, say (owner), reply (owner), ban, kick, timeout, clear.");
  if(name==="say") {
    if(!ownerOnly(message.author.id)) return message.reply("You are not allowed to use this command.");
    const text=message.content.slice(PREFIX.length+3).trim();
    if(!text) return message.reply("Usage: !say message");
    return message.channel.send({content:clean(text),allowedMentions:{parse:[]}});
  }
  if(name==="reply") {
    if(!ownerOnly(message.author.id)) return message.reply("You are not allowed to use this command.");
    const id=args.shift(), text=args.join(" ");
    if(!id || !/^\d{17,20}$/.test(id) || !text) return message.reply("Usage: !reply MESSAGE_ID text");
    const target=await message.channel.messages.fetch(id).catch(()=>null);
    if(!target) return message.reply("Message not found in this channel.");
    return target.reply({content:clean(text),allowedMentions:{repliedUser:false}});
  }
  if(name==="clear" && member.permissions.has(PermissionFlagsBits.ManageMessages)) {
    const n=Number(args[0]); if(!Number.isInteger(n)||n<1||n>100) return message.reply("Usage: !clear 1-100");
    const result=await message.channel.bulkDelete(n,true); return message.reply("Deleted "+result.size+" messages.");
  }
  if(["ban","kick","timeout"].includes(name)) {
    const permission=name==="ban"?PermissionFlagsBits.BanMembers:name==="kick"?PermissionFlagsBits.KickMembers:PermissionFlagsBits.ModerateMembers;
    if(!member.permissions.has(permission)) return message.reply("You do not have permission.");
    const user=message.mentions.users.first(); if(!user) return message.reply("Mention a member.");
    const target=await message.guild.members.fetch(user.id).catch(()=>null);
    if(!target || user.id===message.author.id || user.id===client.user.id) return message.reply("Invalid target.");
    const reason=args.slice(1).join(" ")||"Action by "+message.author.tag;
    if(name==="ban") await target.ban({reason});
    if(name==="kick") await target.kick(reason);
    if(name==="timeout") await target.timeout(10*60000,reason);
    return message.reply(name+" completed for "+user.tag+".");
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
      await interaction.deferReply({flags:MessageFlags.Ephemeral});
      await slash(interaction);
    }
    if(interaction.isButton() && interaction.customId==="ticket:create") await createTicket(interaction);
    if(interaction.isButton() && interaction.customId==="ticket:close") {
      const channel=interaction.channel, owner=channel.topic?.replace("ticket-owner:","");
      if(owner!==interaction.user.id && !interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels))
        return interaction.reply({content:"Only the ticket owner or a moderator can close this ticket.",flags:MessageFlags.Ephemeral});
      if(db) await db.query("UPDATE tickets SET status='closed' WHERE channel_id=$1",[channel.id]);
      await interaction.reply({content:"Ticket closed. This channel will be deleted in 5 seconds."});
      setTimeout(()=>channel.delete("Ticket closed").catch(()=>{}),5000);
    }
  } catch(error) {
    console.error(error);
    if(interaction.isRepliable()) {
      const payload={content:"❌ حصل خطأ أثناء تنفيذ الأمر. جرّب مرة أخرى، ولو اتكرر راجع Logs.",flags:MessageFlags.Ephemeral};
      if(interaction.deferred) await interaction.editReply(payload).catch(()=>{});
      else if(interaction.replied) await interaction.followUp(payload).catch(()=>{});
      else await interaction.reply(payload).catch(()=>{});
    }
  }
});
client.on(Events.MessageCreate,message=>prefix(message).catch(console.error));
client.on(Events.GuildMemberAdd,async member=>{
  const id=process.env.WELCOME_CHANNEL_ID;
  const channel=id && member.guild.channels.cache.get(id);
  if(channel?.isTextBased()) channel.send("Welcome "+member.toString()+" to **"+member.guild.name+"**!").catch(console.error);
});
process.on("unhandledRejection",error=>console.error("Unhandled rejection:",error));

(async()=>{ await setupDb(); await client.login(TOKEN); })().catch(error=>{console.error("Startup failed:",error);process.exit(1);});
