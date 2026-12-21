import {
  ChannelType,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  SectionBuilder,
  ThumbnailBuilder,
  TextDisplayBuilder,
  MessageFlagsBitField,
} from 'discord.js';
import { promisify } from 'util';
import { Duration } from 'luxon';
const setTimeoutPromise = promisify(setTimeout);

async function hasPermissionToSendMessage(client, message) {
  if (!message.guild) return true;
  const me = message.guild.members.me;
  if (!me.permissions.has('SendMessages')) return false;
  if (me.isCommunicationDisabled()) return false;
  return message.channel.permissionsFor(client.user.id).has('SendMessages');
}

async function handleEconomyEvent(client, message) {
  if (message.channel.type === ChannelType.DM) return;
  if (!message.guild) return;

  try {
    const [economyRows] = await client.db.query(
      /* sql */ `
        SELECT
          *
        FROM
          economy_settings
        WHERE
          server_id = ?
      `,
      [message.guild.id],
    );

    const min = economyRows[0]?.chat_min || 10;
    const max = economyRows[0]?.chat_max || 100;

    const [cooldownRows] = await client.db.query(
      /* sql */ `
        SELECT
          duration
        FROM
          cooldown_settings
        WHERE
          server_id = ?
          AND cooldown_name = 'chat'
      `,
      [message.guild.id],
    );
    const cooldown = cooldownRows[0]?.duration || 60;

    const [userCooldownRows] = await client.db.query(
      /* sql */ `
        SELECT
          *
        FROM
          cooldowns
        WHERE
          user_id = ?
          AND cooldown_name = 'slut'
          AND expires_at > NOW()
      `,
      [message.author.id],
    );
    const expiresAt = userCooldownRows[0]?.expires_at;

    if (expiresAt) {
      const timeleft = new Date(expiresAt) - Date.now();
      if (timeleft > 0 && timeleft <= cooldown * 1000) {
        return;
      }
    }

    await client.db.query(
      /* sql */ `
        INSERT INTO
          cooldowns (server_id, user_id, cooldown_name, expires_at)
        VALUES
          (?, ?, ?, NOW() + INTERVAL ? SECOND) ON DUPLICATE KEY
        UPDATE expires_at =
        VALUES
          (expires_at)
      `,
      [message.guild.id, message.author.id, 'chat', cooldown],
    );

    const amount = Math.floor(Math.random() * (max - min + 1) + min);
    await client.db.execute(
      /* sql */
      `
        INSERT INTO
          economy_balances (server_id, user_id, cash)
        VALUES
          (?, ?, ?) ON DUPLICATE KEY
        UPDATE cash = cash +
        VALUES
          (cash)
      `,
      [message.guild.id, message.author.id, amount],
    );
  } catch (error) {
    client.logger.error(error);
  }
}

async function handleChatbot(client, message) {
  let processingMessage;
  try {
    if (!message.guild) return;
    if (client.config.chatbotServerIds?.length > 0) {
      if (!client.config.chatbotServerIds.includes(message.guild.id)) return;
    }
    if (!client.config.ollamaHost) return;
    if (!client.config.ollamaModel) return;
    if (message.channel.id !== client.config.chatbotThreadId && !message.mentions.has(client.user)) return;
    if (message.flags.has(MessageFlagsBitField.Flags.SuppressNotifications)) return;

    // Don't respond if a bot role is mentioned or if @here or @everyone is mentioned
    const botRoles = message.guild.members.me.roles.cache;
    const roleMentions = message.mentions.roles;
    const botRoleMentioned = botRoles.some((role) => roleMentions.has(role.id));
    if (botRoleMentioned) return;
    if (message.content.includes('@​here') || message.content.includes('@​everyone')) return;

    const [settingsRows] = await client.db.execute(
      /* sql */ `
        SELECT
          chatbot
        FROM
          server_settings
        WHERE
          server_id = ?
      `,
      [message.guild.id],
    );
    let enabled = settingsRows[0]?.chatbot === 1;

    if (settingsRows.length === 0) {
      // If no settings found, create default settings
      await client.db.execute(
        /* sql */ `
          INSERT INTO
            server_settings (server_id, chatbot)
          VALUES
            (?, 0)
        `,
        [message.guild.id],
      );
      enabled = false;
    }

    if (!enabled) {
      return;
    }

    const [cooldownRows] = await client.db.execute(
      /* sql */ `
        SELECT
          duration
        FROM
          cooldown_settings
        WHERE
          server_id = ?
          AND cooldown_name = 'chatbot'
      `,
      [message.guild.id],
    );
    const cooldown = cooldownRows[0]?.duration || 10;

    const [userCooldownRows] = await client.db.execute(
      /* sql */ `
        SELECT
          *
        FROM
          cooldowns
        WHERE
          user_id = ?
          AND cooldown_name = 'chatbot'
          AND expires_at > NOW()
      `,
      [message.author.id],
    );
    const expiresAt = userCooldownRows[0]?.expires_at;

    // Check if the user is on cooldown
    if (expiresAt) {
      const timeleft = new Date(expiresAt).getTime() - Date.now();
      if (timeleft > 0 && timeleft <= cooldown * 1000) {
        const timeLeftFormatted = Duration.fromMillis(timeleft).shiftTo('minutes', 'seconds').toHuman();

        return message.reply({
          content: `Please wait ${timeLeftFormatted} before using the chatbot again.`,
          allowedMentions: { repliedUser: false },
        });
      }
    }

    // Send initial processing message
    try {
      processingMessage = await message.reply({
        content: '⏳ Processing your input... (Running on a P40 GPU - this may take a moment)',
        allowedMentions: { repliedUser: false },
      });
    } catch {
      processingMessage = await message.channel.send({
        content: '⏳ Processing your input... (Running on a P40 GPU - this may take a moment)',
        allowedMentions: { repliedUser: false },
      });
    }

    const chatbotResponse = await client.util.chatbotApiRequest(client, message);

    if (chatbotResponse?.toString().startsWith('Please wait')) {
      await processingMessage.edit({
        content: chatbotResponse,
      });
      return;
    }

    let reply = chatbotResponse?.message?.content?.replace('{message.guild.name}', message.guild.name);
    if (reply) {
      reply = await client.util.clean(client, reply);
      function splitMessage(text, maxLength = 2000) {
        const lines = text.split('\n');
        const chunks = [];
        let current = '';

        for (const line of lines) {
          if ((current + '\n' + line).length > maxLength) {
            if (current) chunks.push(current);
            if (line.length > maxLength) {
              // Split long line further
              const parts = line.match(new RegExp(`.{1,${maxLength}}`, 'g'));
              chunks.push(...parts);
              current = '';
            } else {
              current = line;
            }
          } else {
            current += (current ? '\n' : '') + line;
          }
        }

        if (current) chunks.push(current);
        return chunks;
      }

      const chunks = splitMessage(reply);

      // Edit the processing message with the first chunk
      if (chunks.length > 0) {
        try {
          await processingMessage.edit({
            content: chunks[0],
            allowedMentions: { repliedUser: false },
          });
        } catch {
          await processingMessage.delete().catch(() => {});
          await message.channel.send({ content: chunks[0] });
        }
      }

      // Send remaining chunks if any
      for (let i = 1; i < chunks.length; i++) {
        await setTimeoutPromise(2000);
        await message.channel.send({ content: chunks[i] });
      }

      await client.db.execute(/* sql */ `
        INSERT INTO
          chatbot_stats (id, total_runs)
        VALUES
          (1, 1) ON DUPLICATE KEY
        UPDATE total_runs = total_runs + 1;
      `);
    } else if (chatbotResponse && !reply) {
      console.error('Chatbot response is empty or malformed:', chatbotResponse);

      await processingMessage.edit({
        content: "Sorry, I couldn't generate a response. Please try again later.",
        allowedMentions: { repliedUser: false },
      });
    }

    await client.db.execute(
      /* sql */ `
        INSERT INTO
          cooldowns (server_id, user_id, cooldown_name, expires_at)
        VALUES
          (?, ?, ?, NOW() + INTERVAL ? SECOND) ON DUPLICATE KEY
        UPDATE expires_at =
        VALUES
          (expires_at)
      `,
      [message.guild.id, message.author.id, 'chatbot', cooldown],
    );
  } catch (err) {
    if (processingMessage) await processingMessage?.delete().catch(() => {});
    await message.reply({
      content: "Sorry, I couldn't generate a response due to an error. Please try again later.",
      allowedMentions: { repliedUser: false },
    });
    console.error('Chatbot error:', err);
  }
}

async function sendHoneypotUserMessage(client, message, action) {
  const [honeypotRows] = await client.db.execute(
    /* sql */ `
      SELECT
        *
      FROM
        honeypots
      WHERE
        server_id = ?
    `,
    [message.guild.id],
  );
  const honeypotConfig = honeypotRows[0];
  if (!honeypotConfig) return;

  let description = `You have been ${action === 'ban' ? '**banned**' : '**kicked**'} from **${message.guild.name}** for sending a message in the honeypot channel.`;

  if (honeypotConfig.options?.includes('reinvite') && honeypotConfig.action !== 'ban') {
    description += `\n\nOnce you have figured out how your account was compromised, you can rejoin using this link: ${honeypotConfig.reinvite}`;
  }

  const embed = new EmbedBuilder()
    .setTitle('Honeypot Triggered')
    .setDescription(description)
    .setColor(message.settings.embedColor)
    .setFooter({ text: 'This is an automated message. Replies are not monitored.' });

  await message.author.send({ embeds: [embed] }).catch(() => {});
}

async function refreshHoneypotWarningButton(client, message, action, warningMessageId) {
  if (!warningMessageId) return;

  try {
    const [honeypotRows] = await client.db.execute(
      /* sql */ `
        SELECT
          trigger_count,
          action
        FROM
          honeypots
        WHERE
          server_id = ?
      `,
      [message.guild.id],
    );

    const triggerCount = honeypotRows[0]?.trigger_count ?? 0;
    const action = honeypotRows[0]?.action ?? 'softban';

    const warningMessage = await message.channel.messages.fetch(warningMessageId).catch(() => null);
    if (!warningMessage) return;

    const buttonLabel = action === 'ban' ? `Bans: ${triggerCount}` : `Kicks: ${triggerCount}`;
    const actionText = action === 'ban' ? '**ban**' : '**softban**';

    const warningButton = new ButtonBuilder()
      .setCustomId('warning_button')
      .setLabel(buttonLabel)
      .setEmoji('🍯')
      .setStyle(ButtonStyle.Secondary);

    const honeypotButton = new ActionRowBuilder().addComponents(warningButton);

    const sectionThumb = new SectionBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent('## **DO NOT SEND MESSAGES IN THIS CHANNEL**'),
        new TextDisplayBuilder().setContent(
          `This channel is used to catch spam bots. Any messages sent here will result in a ${actionText}.`,
        ),
      )
      .setThumbnailAccessory(
        new ThumbnailBuilder({
          media: { url: 'https://i.cisn.xyz/piqe4/xUyEwura01/raw.png' },
        }),
      );

    const updatedContainer = new ContainerBuilder()
      .addSectionComponents(sectionThumb)
      .addActionRowComponents(honeypotButton);

    await warningMessage.edit({ components: [updatedContainer] });
  } catch (err) {
    console.error('Failed to refresh honeypot warning button:', err);
  }
}

async function handleHoneypot(client, message) {
  try {
    const [honeypotRows] = await client.db.execute(
      /* sql */ `
        SELECT
          *
        FROM
          honeypots
        WHERE
          server_id = ?
          AND channel_id = ?
      `,
      [message.guild.id, message.channel.id],
    );
    const honeypotConfig = honeypotRows[0];
    if (!honeypotConfig) return false;

    const action = honeypotConfig.action;
    const logChannelId = honeypotConfig.log_channel_id;

    if (action === 'disabled') return false;

    if (action === 'softban') {
      try {
        await sendHoneypotUserMessage(client, message, action);

        if (honeypotConfig.options?.includes('timeout-first')) {
          await message.member.timeout(60 * 60 * 1000, 'Honeypot triggered');
        }
        await message.guild.members.ban(message.author.id, {
          reason: 'Honeypot triggered',
          deleteMessageSeconds: 3600,
        });
        await message.guild.members.unban(message.author.id, {
          reason: 'Honeypot triggered',
        });

        if (logChannelId) {
          const logChannel = message.guild.channels.cache.get(logChannelId);
          if (logChannel) {
            const embed = new EmbedBuilder()
              .setTitle('Honeypot Triggered')
              .setDescription(
                `User ${message.author.tag} (${message.author.id}) triggered the honeypot in ${message.channel}.`,
              )
              .setColor('Red')
              .setTimestamp();

            await logChannel.send({ embeds: [embed] });
          }
        }

        // Log the honeypot trigger in the database
        await client.db.execute(
          /* sql */
          `
            UPDATE honeypots
            SET
              trigger_count = trigger_count + 1
            WHERE
              server_id = ?
          `,
          [message.guild.id],
        );

        await client.db.execute(
          /* sql */
          `
            INSERT INTO
              honeypot_triggers (
                server_id,
                user_id,
                channel_id,
                message_id,
                action_taken
              )
            VALUES
              (?, ?, ?, ?, ?)
          `,
          [message.guild.id, message.author.id, message.channel.id, message.id, 'softban'],
        );

        await refreshHoneypotWarningButton(client, message, honeypotConfig.action, honeypotConfig.warning_message_id);

        return true;
      } catch (error) {
        console.error('Failed to softban user:', error);

        if (logChannelId) {
          const logChannel = message.guild.channels.cache.get(logChannelId);
          if (logChannel) {
            const embed = new EmbedBuilder()
              .setTitle('Honeypot Triggered - Action Failed')
              .setDescription(
                `User ${message.author.tag} (${message.author.id}) triggered the honeypot in ${message.channel}, but the bot failed to **softban** the user.`,
              )
              .setColor('Red')
              .setTimestamp();

            await logChannel.send({ embeds: [embed] });
          }
        }
        return false;
      }
    } else if (action === 'ban') {
      try {
        await sendHoneypotUserMessage(client, message, action);

        await message.guild.members.ban(message.author.id, {
          reason: 'Honeypot triggered',
          deleteMessageSeconds: 3600,
        });

        if (logChannelId) {
          const logChannel = message.guild.channels.cache.get(logChannelId);
          if (logChannel) {
            const embed = new EmbedBuilder()
              .setTitle('Honeypot Triggered')
              .setDescription(
                `User ${message.author.tag} (${message.author.id}) triggered the honeypot in ${message.channel}.`,
              )
              .setColor('Red')
              .setTimestamp();

            await logChannel.send({ embeds: [embed] });
          }
        }

        // Log the honeypot trigger in the database
        await client.db.execute(
          /* sql */
          `
            UPDATE honeypots
            SET
              trigger_count = trigger_count + 1
            WHERE
              server_id = ?
          `,
          [message.guild.id],
        );

        await client.db.execute(
          /* sql */
          `
            INSERT INTO
              honeypot_triggers (
                server_id,
                user_id,
                channel_id,
                message_id,
                action_taken
              )
            VALUES
              (?, ?, ?, ?, ?)
          `,
          [message.guild.id, message.author.id, message.channel.id, message.id, 'ban'],
        );

        await refreshHoneypotWarningButton(client, message, honeypotConfig.action, honeypotConfig.warning_message_id);

        return true;
      } catch (error) {
        console.error('Failed to ban user:', error);

        if (logChannelId) {
          const logChannel = message.guild.channels.cache.get(logChannelId);
          if (logChannel) {
            const embed = new EmbedBuilder()
              .setTitle('Honeypot Triggered - Action Failed')
              .setDescription(
                `User ${message.author.tag} (${message.author.id}) triggered the honeypot in ${message.channel}, but the bot failed to **ban** the user.`,
              )
              .setColor('Red')
              .setTimestamp();

            await logChannel.send({ embeds: [embed] });
          }
        }
        return false;
      }
    }

    return false;
  } catch {
    return false;
  }
}

export async function run(client, message) {
  if (message.author.bot) return;
  if (!(await hasPermissionToSendMessage(client, message))) return;

  const settings = client.getSettings(message.guild);
  message.settings = settings;
  let prefix = settings.prefix;

  const prefixMention = new RegExp(`^(<@!?${client.user.id}>)(\\s+)?`);
  let isCommand = false;

  if (message.guild && message.content.match(prefixMention)) {
    prefix = String(message.guild.members.me);
    isCommand = true;
  } else if (message.content.indexOf(settings.prefix) === 0) {
    isCommand = true;
  }

  // Handle chatbot before economy event if not a command
  if (!isCommand) {
    handleChatbot(client, message);
    const triggered = await handleHoneypot(client, message);
    if (!triggered) {
      handleEconomyEvent(client, message);
    }

    return;
  }

  try {
    // Command handling
    const args = message.content.slice(prefix.length).trim().split(/\s+/g);
    const commandName = args.shift().toLowerCase();
    if (!commandName && prefix === String(message.guild?.me)) {
      return message.channel.send(`The current prefix is: ${settings.prefix}`);
    }

    if (message.guild && !message.member) {
      await message.guild.fetchMember(message.author);
    }

    const level = await client.permlevel(message);
    let isAlias = false;
    let aliasName = null;
    let command = client.commands.get(commandName);
    if (!command) {
      command = client.commands.get(client.aliases.get(commandName));
      aliasName = commandName;
      isAlias = !!client.aliases.get(commandName);
    }

    // If no command found but bot was mentioned, handle chatbot
    if (!command) {
      handleChatbot(client, message);
      return;
    }

    if (message.guild) {
      const [blacklistRows] = await client.db.query(
        /* sql */
        `
          SELECT
            *
          FROM
            server_blacklists
          WHERE
            server_id = ?
            AND user_id = ?
        `,
        [message.guild.id, message.author.id],
      );

      const blacklisted = blacklistRows[0]?.blacklisted;
      const reason = blacklistRows[0]?.reason || 'No reason provided';

      if (blacklisted && level < 4 && (command.help.name !== 'blacklist' || command.help.name !== 'global-blacklist')) {
        const embed = new EmbedBuilder()
          .setTitle('Server Blacklisted')
          .setAuthor({
            name: message.author.tag,
            iconURL: message.author.displayAvatarURL(),
          })
          .setColor(message.settings.embedErrorColor)
          .setDescription(
            `Sorry ${message.author.username}, you are currently blacklisted from using commands in this server.`,
          )
          .addFields([{ name: 'Reason', value: reason, inline: false }]);

        return message.channel.send({ embeds: [embed] });
      }
    }

    const [gblacklistRows] = await client.db.query(
      /* sql */ `
        SELECT
          *
        FROM
          global_blacklists
        WHERE
          user_id = ?
      `,
      [message.author.id],
    );
    const globalBlacklisted = gblacklistRows[0]?.blacklisted;

    if (
      globalBlacklisted &&
      level < 8 &&
      (command.help.name !== 'blacklist' || command.help.name !== 'global-blacklist')
    ) {
      const blacklistReason = gblacklistRows[0]?.reason || 'No reason provided';
      const embed = new EmbedBuilder()
        .setTitle('Global Blacklisted')
        .setAuthor({
          name: message.author.tag,
          iconURL: message.author.displayAvatarURL(),
        })
        .setColor(message.settings.embedErrorColor)
        .setDescription(`Sorry ${message.author.username}, you are currently blacklisted from using commands.`)
        .addFields([{ name: 'Reason', value: blacklistReason, inline: false }]);

      return message.channel.send({ embeds: [embed] });
    }

    if (!message.guild && command.conf.guildOnly) {
      return message.channel.send(
        'This command is unavailable via private message. Please run this command in a server.',
      );
    }

    if (command.conf.nsfw && !message.channel.nsfw) {
      return message.channel.send('This command can only be used in NSFW channels.');
    }

    if (!command.conf.enabled) {
      return message.channel.send('This command is currently disabled.');
    }

    if (level < client.levelCache[command.conf.permLevel]) {
      const embed = new EmbedBuilder()
        .setTitle('Missing Permission')
        .setAuthor({
          name: message.author.tag,
          iconURL: message.author.displayAvatarURL(),
        })
        .setColor(settings.embedErrorColor)
        .addFields([
          {
            name: 'Your Level',
            value: `${level} (${client.permLevels.find((l) => l.level === level).name})`,
            inline: true,
          },
          {
            name: 'Required Level',
            value: `${client.levelCache[command.conf.permLevel]} (${command.conf.permLevel})`,
            inline: true,
          },
        ]);

      return message.channel.send({ embeds: [embed] });
    }

    let premiumStatus = false;
    let [serverSettingsRows] = [];

    if (message.guild) {
      [serverSettingsRows] = await client.db.execute(
        /* sql */ `
          SELECT
            premium
          FROM
            server_settings
          WHERE
            server_id = ?
        `,
        [message.guild.id],
      );
    }

    const [userSettingsRows] = await client.db.execute(
      /* sql */ `
        SELECT
          premium
        FROM
          user_settings
        WHERE
          user_id = ?
      `,
      [message.author.id],
    );

    if (serverSettingsRows?.[0]?.premium === true || userSettingsRows[0]?.premium === true) {
      premiumStatus = true;
    }

    if (command.conf.requireSupporter && !premiumStatus) {
      const embed = new EmbedBuilder()
        .setTitle('Supporter Required')
        .setAuthor({
          name: message.author.tag,
          iconURL: message.author.displayAvatarURL(),
        })
        .setColor(settings.embedErrorColor)
        .setDescription('This command requires you or the server to be a supporter on Patreon.');

      return message.channel.send({ embeds: [embed] });
    }

    const cooldownSeconds = command.conf?.cooldown ?? 0;
    if (cooldownSeconds > 0) {
      const [rows] = await client.db.execute(
        /* sql */
        `
          SELECT
            expires_at
          FROM
            cooldowns
          WHERE
            server_id = ?
            AND user_id = ?
            AND cooldown_name = ?
        `,
        [message.guild.id, message.author.id, command.help.name],
      );

      const now = new Date();
      if (rows.length && new Date(rows[0].expires_at) > now) {
        const diff = (new Date(rows[0].expires_at) - now) / 1000;
        // Command is on cooldown
        return message.reply(`Chill, you're on cooldown for another ${diff.toFixed(1)} seconds.`);
      }

      const expiresAt = new Date(Date.now() + cooldownSeconds * 1000);
      await client.db.execute(
        /* sql */
        `
          INSERT INTO
            cooldowns (server_id, user_id, cooldown_name, expires_at)
          VALUES
            (?, ?, ?, ?) ON DUPLICATE KEY
          UPDATE expires_at =
          VALUES
            (expires_at)
        `,
        [message.guild.id, message.author.id, command.help.name, expiresAt],
      );
    }

    if (command.conf.requiredArgs > args.length) {
      const embed = new EmbedBuilder()
        .setAuthor({
          name: message.author.username,
          iconURL: message.author.displayAvatarURL(),
        })
        .setColor(settings.embedErrorColor)
        .setTitle('Missing Command Arguments')
        .setFooter({ text: '[] = optional, <> = required' })
        .addFields([
          {
            name: 'Incorrect Usage',
            value: settings.prefix + command.help.usage,
          },
          {
            name: 'Examples',
            value: command.help.examples?.join('\n') || 'None',
          },
        ]);

      return message.channel.send({ embeds: [embed] });
    }

    message.author.permLevel = level;

    await command.run(message, args, level);
    const isText = true;
    const isSlash = false;

    await client.db.query('CALL updateCommandStats(?, ?, ?, ?, ?)', [
      command.help.name,
      isText ? 1 : 0,
      isSlash ? 1 : 0,
      isAlias ? 1 : 0,
      aliasName || null,
    ]);
  } catch (error) {
    console.error('Error running command:', error);
    return message.channel.send('There was an error executing that command: ' + error.message);
  }
}
