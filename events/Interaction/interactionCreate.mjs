import {
  EmbedBuilder,
  MessageFlags,
  ChannelType,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  LabelBuilder,
  TextDisplayBuilder,
  ContainerBuilder,
  SectionBuilder,
  ThumbnailBuilder,
  AttachmentBuilder,
} from 'discord.js';
import { stripIndents } from 'common-tags';
import * as discordTranscripts from 'discord-html-transcripts-v2';
import randomChannelNames from '../../resources/random-channel-names.json' with { type: 'json' };

async function createHoneypotReinvite(client, interaction, channelId) {
  if (!channelId) return null;

  const channel =
    interaction.guild.channels.cache.get(channelId) ??
    (await interaction.guild.channels.fetch(channelId).catch(() => null));

  if (!channel?.createInvite) return null;

  try {
    const invite = await channel.createInvite({
      maxAge: 0,
      maxUses: 0,
      unique: false,
      reason: 'Creating invite for reinvite option',
    });

    return invite?.url ?? null;
  } catch (error) {
    console.error('Failed to create honeypot reinvite link:', error);
    return null;
  }
}

export async function run(client, interaction) {
  interaction.settings = client.getSettings(interaction.guild);
  const level = await client.permlevel(interaction);

  try {
    // Check for global blacklist
    const [gblacklistRows] = await client.db.execute(
      /* sql */ `
        SELECT
          *
        FROM
          global_blacklists
        WHERE
          user_id = ?
      `,
      [interaction.user.id],
    );
    const globalBlacklisted = gblacklistRows[0]?.blacklisted;

    if (globalBlacklisted && level < 8) {
      const blacklistReason = gblacklistRows[0]?.reason || 'No reason provided';

      const embed = new EmbedBuilder()
        .setTitle('Global Blacklisted')
        .setAuthor({ name: interaction.user.tag, iconURL: interaction.user.displayAvatarURL() })
        .setColor(interaction.settings.embedErrorColor)
        .setDescription(`Sorry ${interaction.user.username}, you are currently blacklisted from using commands.`)
        .addFields([{ name: 'Reason', value: blacklistReason, inline: false }]);

      return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
    }

    // Check for server blacklist
    if (interaction.guild) {
      const [blacklistRows] = await client.db.execute(
        `SELECT * FROM server_blacklists WHERE server_id = ? AND user_id = ?`,
        [interaction.guild.id, interaction.user.id],
      );

      const blacklisted = blacklistRows[0]?.blacklisted;
      const reason = blacklistRows[0]?.reason || 'No reason provided';

      if (blacklisted && level < 4) {
        const embed = new EmbedBuilder()
          .setTitle('Server Blacklisted')
          .setAuthor({ name: interaction.user.tag, iconURL: interaction.user.displayAvatarURL() })
          .setColor(interaction.settings.embedErrorColor)
          .setDescription(
            `Sorry ${interaction.user.username}, you are currently blacklisted from using commands in this server.`,
          )
          .addFields([{ name: 'Reason', value: reason, inline: false }]);

        return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
      }
    }

    if (interaction.isCommand()) {
      const slashCommand = client.slashCommands.get(interaction.commandName);
      if (!slashCommand) return;

      if (level < client.levelCache[slashCommand.conf.permLevel]) {
        const embed = new EmbedBuilder()
          .setTitle('Missing Permission')
          .setAuthor({ name: interaction.user.tag, iconURL: interaction.user.displayAvatarURL() })
          .setColor(interaction.settings.embedErrorColor)
          .addFields([
            {
              name: 'Your Level',
              value: `${level} (${client.permLevels.find((l) => l.level === level).name})`,
              inline: true,
            },
            {
              name: 'Required Level',
              value: `${client.levelCache[slashCommand.conf.permLevel]} (${slashCommand.conf.permLevel})`,
              inline: true,
            },
          ]);

        return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
      }

      if (slashCommand.conf.requireSupporter) {
        // Check if the server is a supporter server in the database
        const [serverRows] = await client.db.execute(
          /* sql */ `
            SELECT
              premium
            FROM
              server_settings
            WHERE
              server_id = ?
          `,
          [interaction.guild ? interaction.guild.id : interaction.channel.guild.id],
        );

        // Check if the user has a premium status in the database
        const [userRows] = await client.db.execute(
          /* sql */ `
            SELECT
              premium
            FROM
              user_settings
            WHERE
              user_id = ?
          `,
          [interaction.user ? interaction.user.id : interaction.user.id],
        );

        // If neither the server nor the user has premium, return an error
        if (!serverRows?.[0]?.premium || !userRows?.[0]?.premium) {
          const embed = new EmbedBuilder()
            .setTitle('Supporter Required')
            .setAuthor({ name: interaction.user.tag, iconURL: interaction.user.displayAvatarURL() })
            .setColor(interaction.settings.embedErrorColor)
            .setDescription('This command requires you or the server to be a supporter on Patreon.');

          return interaction.reply({
            embeds: [embed],
            flags: MessageFlags.Ephemeral,
          });
        }
      }

      try {
        await slashCommand.run(interaction, level);
        const isText = false;
        const isSlash = true;
        const isAlias = false;
        const aliasName = null;

        await client.db.execute(/* sql */ `CALL updateCommandStats (?, ?, ?, ?, ?)`, [
          interaction.commandName,
          isText ? 1 : 0,
          isSlash ? 1 : 0,
          isAlias ? 1 : 0,
          aliasName || null,
        ]);
      } catch (error) {
        console.error(`Error executing slash command ${interaction.commandName}:`, error);
        client.logger.error(error);
        if (interaction.replied) {
          interaction
            .followUp({
              content: `There was a problem with your request.\n\`\`\`${error.message}\`\`\``,
              flags: MessageFlags.Ephemeral,
            })
            .catch((e) => client.logger.error('An error occurred following up on an error', e));
        } else {
          interaction
            .editReply({
              content: `There was a problem with your request.\n\`\`\`${error.message}\`\`\``,
              flags: MessageFlags.Ephemeral,
            })
            .catch((e) => client.logger.error('An error occurred replying on an error', e));
        }
      }
    }

    if (interaction.isAutocomplete()) {
      const slashCommand = client.slashCommands.get(interaction.commandName);
      if (!slashCommand) return;
      await slashCommand.autoComplete(interaction);
    }

    if (interaction.isButton()) {
      if (interaction.customId === 'create_ticket') {
        const [rows] = await client.db.execute(
          /* sql */ `
            SELECT
              *
            FROM
              ticket_settings
            WHERE
              server_id = ?
          `,
          [interaction.guild.id],
        );

        if (rows.length === 0) {
          return interaction.reply({
            content:
              'The ticket system has not been setup in this server. Please contact a server administrator to re-run the setup command.',
            flags: MessageFlags.Ephemeral,
          });
        }

        const [blacklistRows] = await client.db.execute(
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
          [interaction.guild.id, interaction.user.id],
        );

        const blacklisted = blacklistRows[0]?.blacklisted;
        const reason = blacklistRows[0]?.reason || 'No reason provided';

        if (blacklisted && level < 4) {
          const embed = new EmbedBuilder()
            .setTitle('Blacklisted')
            .setAuthor({ name: interaction.user.tag, iconURL: interaction.user.displayAvatarURL() })
            .setColor(interaction.settings.embedErrorColor)
            .setDescription(
              `Sorry ${interaction.user.username}, you are currently blacklisted from using tickets in this server.`,
            )
            .addFields([{ name: 'Reason', value: reason, inline: false }]);

          return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
        }

        const [userTicketRows] = await client.db.execute(
          /* sql */
          `
            SELECT
              COUNT(*) AS ticket_count
            FROM
              user_tickets
            WHERE
              server_id = ?
              AND user_id = ?
          `,
          [interaction.guild.id, interaction.user.id],
        );
        let userTickets = 0;
        if (userTicketRows.length) {
          userTickets = userTicketRows[0].ticket_count;
        }

        if (userTickets >= rows[0].ticket_limit) {
          return interaction.reply({
            content: `Sorry ${interaction.member.displayName}, you already have ${userTickets} of ${rows[0].ticket_limit} tickets open. Please close one before making a new one.`,
            flags: MessageFlags.Ephemeral,
          });
        }

        // Create the modal
        const reasonInput = new TextInputBuilder()
          .setMinLength(1)
          .setMaxLength(1024)
          .setCustomId('reasonInput')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true);

        const reasonLabel = new LabelBuilder()
          .setLabel('Reason')
          .setDescription('Please provide a reason for the ticket.')
          .setTextInputComponent(reasonInput);

        const modal = new ModalBuilder()
          .setCustomId('ticket_reason')
          .setTitle('Ticket Reason')
          .addLabelComponents(reasonLabel);

        await interaction.showModal(modal);
      }

      if (interaction.customId === 'close_ticket') {
        const [rows] = await client.db.execute(
          /* sql */ `
            SELECT
              *
            FROM
              ticket_settings
            WHERE
              server_id = ?
          `,
          [interaction.guild.id],
        );

        if (rows.length === 0) {
          return interaction.reply({
            content:
              'The ticket system has not been setup in this server. Please contact a server administrator to re-run the setup command.',
            flags: MessageFlags.Ephemeral,
          });
        }

        // Create the modal
        const modal = new ModalBuilder().setCustomId('close_ticket_reason').setTitle('Ticket Close Reason');

        const reasonLabel = new LabelBuilder()
          .setLabel('Why are you closing this ticket?')
          .setTextInputComponent(
            new TextInputBuilder()
              .setMaxLength(1024)
              .setCustomId('reasonInput')
              .setStyle(TextInputStyle.Paragraph)
              .setRequired(false),
          );

        modal.addLabelComponents(reasonLabel);

        await interaction.showModal(modal);
      }

      // Handle giveaway entry button
      if (interaction.customId === 'giveaway_enter') {
        const giveawayId = interaction.message.id;

        const [giveawayRows] = await client.db.execute(
          /* sql */ `
            SELECT
              *
            FROM
              giveaways
            WHERE
              server_id = ?
              AND message_id = ?
          `,
          [interaction.guild.id, giveawayId],
        );

        if (giveawayRows.length === 0) {
          return interaction.reply({
            content: 'This giveaway is no longer active.',
            flags: MessageFlags.Ephemeral,
          });
        }

        const giveaway = giveawayRows[0];

        if (giveaway.required_role) {
          if (!interaction.member.roles.cache.has(giveaway.required_role)) {
            const roleEmbed = new EmbedBuilder()
              .setTitle('Role Required')
              .setAuthor({ name: interaction.user.tag, iconURL: interaction.user.displayAvatarURL() })
              .setColor(interaction.settings.embedErrorColor)
              .setDescription(
                `Sorry ${interaction.user.username}, you must have the <@&${giveaway.required_role}> role to enter this giveaway.`,
              );

            return interaction.reply({
              embeds: [roleEmbed],
              flags: MessageFlags.Ephemeral,
            });
          }
        }

        const [entryRows] = await client.db.execute(
          /* sql */ `
            SELECT
              *
            FROM
              giveaway_entries
            WHERE
              server_id = ?
              AND message_id = ?
              AND user_id = ?
          `,
          [interaction.guild.id, interaction.message.id, interaction.user.id],
        );

        if (entryRows.length > 0) {
          const embed = new EmbedBuilder()
            .setTitle('Already Entered')
            .setAuthor({ name: interaction.user.tag, iconURL: interaction.user.displayAvatarURL() })
            .setColor(interaction.settings.embedErrorColor)
            .setDescription('You have already entered this giveaway.');

          const exitButton = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId(`giveaway_exit_${giveawayId}`)
              .setLabel('Exit Giveaway')
              .setEmoji('❌')
              .setStyle(ButtonStyle.Danger),
          );

          return interaction.reply({ embeds: [embed], components: [exitButton], flags: MessageFlags.Ephemeral });
        }

        await client.db.execute(
          /* sql */ `
            INSERT INTO
              giveaway_entries (server_id, message_id, user_id)
            VALUES
              (?, ?, ?)
          `,
          [interaction.guild.id, giveawayId, interaction.user.id],
        );

        const [rows] = await client.db.execute(
          /* sql */
          `
            SELECT
              COUNT(*) AS total
            FROM
              giveaway_entries
            WHERE
              message_id = ?
          `,
          [giveawayId],
        );
        const entryCount = rows[0].total;

        const enterButton = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId('giveaway_enter')
            .setLabel(`Enter (${entryCount})`)
            .setEmoji('🎉')
            .setStyle(ButtonStyle.Primary),
        );

        await interaction.message.edit({ components: [enterButton] });

        const embed = new EmbedBuilder()
          .setTitle('Giveaway Entry')
          .setAuthor({ name: interaction.user.tag, iconURL: interaction.user.displayAvatarURL() })
          .setColor(interaction.settings.embedSuccessColor)
          .setDescription(`You have successfully entered the giveaway for **${giveaway.prize}**!`)
          .setTimestamp();

        return interaction.reply({
          embeds: [embed],
          flags: MessageFlags.Ephemeral,
        });
      }

      // Handle giveaway exit button
      if (interaction.customId.startsWith('giveaway_exit')) {
        const giveawayId = interaction.customId.split('_')[2];

        await client.db.execute(
          /* sql */ `
            DELETE FROM giveaway_entries
            WHERE
              message_id = ?
              AND user_id = ?
          `,
          [giveawayId, interaction.user.id],
        );

        const [countRows] = await client.db.execute(
          /* sql */
          `
            SELECT
              COUNT(*) AS total
            FROM
              giveaway_entries
            WHERE
              message_id = ?
          `,
          [giveawayId],
        );
        const newCount = countRows[0].total;

        const giveawayChannel = interaction.channel;
        const originalMsg = await giveawayChannel.messages.fetch(giveawayId);

        const updatedButton = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId('giveaway_enter')
            .setLabel(`Enter (${newCount})`)
            .setEmoji('🎉')
            .setStyle(ButtonStyle.Primary),
        );

        await originalMsg.edit({ components: [updatedButton] });

        const embed = new EmbedBuilder()
          .setTitle('Giveaway Exit')
          .setAuthor({ name: interaction.user.tag, iconURL: interaction.user.displayAvatarURL() })
          .setColor(interaction.settings.embedSuccessColor)
          .setDescription(`You have exited the giveaway for **${originalMsg.embeds[0].title}**.`)
          .setTimestamp();

        return interaction.update({
          embeds: [embed],
          flags: MessageFlags.Ephemeral,
        });
      }

      // Handle honeypot warning button
      if (interaction.customId === 'warning_button') {
        // Fetch the honeypot settings from the database for this server and globally
        const [honeypotRows] = await client.db.execute(
          /* sql */ `
            SELECT
              SUM(trigger_count) AS total_triggers
            FROM
              honeypots
            WHERE
              server_id = ?
          `,
          [interaction.guild.id],
        );
        const honeypotConfig = honeypotRows[0];

        const [rows] = await client.db.execute(/* sql */ `
          SELECT
            COUNT(*) AS total_triggers,
            COUNT(DISTINCT server_id) AS servers_triggered,
            COUNT(DISTINCT user_id) AS unique_users
          FROM
            honeypot_triggers
        `);

        const embed = new EmbedBuilder()
          .setTitle('Honeypot Trigger Stats')
          .setColor(interaction.settings.embedColor)
          .setDescription(
            stripIndents`**Server Stats:**
            Total moderated in this server: \`${honeypotConfig.total_triggers.toLocaleString()}\`
            
            **Global Stats:**
            Total triggers across all servers: \`${rows[0].total_triggers.toLocaleString()}\`
            Total servers triggered: \`${rows[0].servers_triggered.toLocaleString()}\`
            Total unique users triggered: \`${rows[0].unique_users.toLocaleString()}\``,
          );

        return interaction.reply({
          embeds: [embed],
          flags: MessageFlags.Ephemeral,
        });
      }

      // Handle reopen ticket button
      if (interaction.customId === 'reopen_ticket') {
        try {
          const [rows] = await client.db.execute(
            /* sql */ `
              SELECT
                *
              FROM
                ticket_settings
              WHERE
                server_id = ?
            `,
            [interaction.guild.id],
          );

          if (rows.length === 0) {
            return interaction.reply({
              content:
                'The ticket system has not been setup in this server. Please contact a server administrator to re-run the setup command.',
              flags: MessageFlags.Ephemeral,
            });
          }

          const [ownerRows] = await client.db.execute(
            /* sql */
            `
              SELECT
                user_id
              FROM
                user_tickets
              WHERE
                server_id = ?
                AND channel_id = ?
            `,
            [interaction.guild.id, interaction.channel.id],
          );

          const owner = ownerRows[0]?.user_id;

          if (!owner) {
            return interaction.reply({
              content: 'This ticket does not have an owner.',
              flags: MessageFlags.Ephemeral,
            });
          }

          if (interaction.user.id !== owner) {
            return interaction.reply({
              content: 'Only the ticket owner can reopen this ticket.',
              flags: MessageFlags.Ephemeral,
            });
          }

          const modal = new ModalBuilder().setCustomId('reopen_ticket_reason').setTitle('Reopen Ticket');

          const reasonInput = new TextInputBuilder()
            .setCustomId('reopen_reason_input')
            .setMinLength(1)
            .setMaxLength(1024)
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true);

          const reasonlabel = new LabelBuilder()
            .setLabel('What do you still need help with?')
            .setDescription('Please provide a reason for reopening the ticket.')
            .setTextInputComponent(reasonInput);

          modal.addLabelComponents(reasonlabel);

          return interaction.showModal(modal);
        } catch (err) {
          client.logger.error(err);
          return interaction.reply({
            content: 'An error occurred while reopening the ticket.',
            flags: MessageFlags.Ephemeral,
          });
        }
      }

      // Handle delete ticket now button
      if (interaction.customId === 'delete_ticket_now') {
        try {
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });

          const [settingsRows] = await client.db.execute(
            /* sql */ `
              SELECT
                role_id,
                logging_id
              FROM
                ticket_settings
              WHERE
                server_id = ?
            `,
            [interaction.guild.id],
          );

          if (settingsRows.length === 0) {
            return interaction.editReply({
              content:
                'The ticket system has not been setup in this server. Please contact a server administrator to re-run the setup command.',
            });
          }

          const roleID = settingsRows[0].role_id;
          const logID = settingsRows[0].logging_id;
          const [ownerRows] = await client.db.execute(
            /* sql */
            `
              SELECT
                user_id,
                close_reason
              FROM
                user_tickets
              WHERE
                server_id = ?
                AND channel_id = ?
            `,
            [interaction.guild.id, interaction.channel.id],
          );

          const owner = ownerRows[0]?.user_id;
          const closeReason = ownerRows[0]?.close_reason || 'No reason specified';

          if (!owner) {
            return interaction.editReply({
              content: 'This ticket does not have an owner.',
            });
          }

          // Check if user is owner or has support role
          if (interaction.user.id !== owner && !interaction.member.roles.cache.has(roleID)) {
            const embed = new EmbedBuilder()
              .setColor(interaction.settings.embedErrorColor)
              .setDescription(`Only the ticket owner or members of <@&${roleID}> can delete this ticket.`);

            return interaction.editReply({
              embeds: [embed],
            });
          }

          // Create transcript before deleting channel
          let transcriptFailed = false;
          let transcript = null;
          let transcriptURL;
          let transcriptAttachment = null;

          try {
            transcript = await discordTranscripts.createTranscript(interaction.channel, {
              returnType: 'string',
              poweredBy: false,
            });
            if (client.botPanelClient?.connected) {
              transcriptURL = await client.botPanelClient.uploadTranscript(interaction.guild.id, transcript);
            } else {
              transcriptAttachment = new AttachmentBuilder(Buffer.from(transcript, 'utf-8'), {
                name: `transcript-${interaction.channel.id}.html`,
              });
            }
          } catch (err) {
            console.error(
              `Failed to create transcript for ticket ${interaction.channel.id} in server ${interaction.guild.id}:`,
              err,
            );
            transcriptURL = null;
            if (!transcriptAttachment && transcript !== null) {
              transcriptAttachment = new AttachmentBuilder(Buffer.from(transcript, 'utf-8'), {
                name: `transcript-${interaction.channel.id}.html`,
              });
            } else {
              transcriptFailed = true;
            }
          }

          let components = [];
          let files = [];
          if (transcriptURL) {
            const linkButton = new ButtonBuilder()
              .setLabel('View Transcript')
              .setStyle(ButtonStyle.Link)
              .setURL(transcriptURL);
            components.push(new ActionRowBuilder().addComponents(linkButton));
          } else if (transcriptAttachment) {
            files.push(transcriptAttachment);
          }

          if (!transcriptURL && !transcriptAttachment) {
            transcriptFailed = true;
          }

          // Send transcript and close info to ticket owner
          let receivedMessage = true;
          const ticketOwner = await client.users.fetch(owner).catch(() => {
            receivedMessage = false;
          });
          if (ticketOwner) {
            const userEmbed = new EmbedBuilder()
              .setTitle('Ticket Closed & Deleted')
              .setColor(interaction.settings.embedColor)
              .setDescription('Your ticket has been deleted.')
              .addFields([
                { name: 'Server', value: interaction.guild.name, inline: false },
                { name: 'Close Reason', value: closeReason, inline: false },
              ])
              .setTimestamp();

            if (transcriptFailed) {
              userEmbed.addFields([
                {
                  name: 'Notice',
                  value: 'Failed to create the transcript for this ticket.',
                  inline: false,
                },
              ]);
            }

            await ticketOwner.send({ embeds: [userEmbed], components, files }).catch(() => {
              receivedMessage = false;
            });
          }

          // Send notification to log channel
          const logChannel = interaction.guild.channels.cache.get(logID);
          if (logChannel) {
            const logEmbed = new EmbedBuilder()
              .setAuthor({ name: ticketOwner?.displayName || owner, iconURL: ticketOwner?.displayAvatarURL() })
              .setTitle('Ticket Deleted by Owner/Support')
              .setColor(interaction.settings.embedColor)
              .addFields([
                { name: 'Author', value: `<@${owner}> (${owner})`, inline: false },
                { name: 'Channel', value: `${interaction.channel.name}: ${interaction.channel.id}`, inline: false },
                { name: 'Close Reason', value: closeReason, inline: false },
              ])
              .setTimestamp();

            if (!receivedMessage) {
              logEmbed.addFields([
                {
                  name: 'Notice',
                  value: 'Failed to send message to ticket owner.',
                  inline: false,
                },
              ]);
            }

            if (transcriptFailed) {
              logEmbed.addFields([
                {
                  name: 'Notice',
                  value: 'Failed to create the transcript for this ticket.',
                  inline: false,
                },
              ]);
            }

            await logChannel.send({ embeds: [logEmbed], components, files }).catch((e) => console.error(e));
          }

          // Delete the ticket record from database
          await client.db.execute(
            /* sql */
            `
              DELETE FROM user_tickets
              WHERE
                server_id = ?
                AND channel_id = ?
            `,
            [interaction.guild.id, interaction.channel.id],
          );

          // Delete ticket members
          await client.db.execute(
            /* sql*/
            `
              DELETE FROM ticket_members
              WHERE
                server_id = ?
                AND channel_id = ?
            `,
            [interaction.guild.id, interaction.channel.id],
          );

          // Delete the channel
          return interaction.channel.delete('Ticket deleted by owner or support');
        } catch (err) {
          console.error('Error in ticket deletion:', err);
          client.logger.error(err);
          return interaction.editReply('An error occurred while deleting the ticket.');
        }
      }
    }

    if (interaction.isModalSubmit()) {
      // Handle modal submissions for ticket creation
      if (interaction.customId === 'ticket_reason') {
        const [rows] = await client.db.execute(
          /* sql */ `
            SELECT
              *
            FROM
              ticket_settings
            WHERE
              server_id = ?
          `,
          [interaction.guild.id],
        );

        if (rows.length === 0) {
          return interaction.reply({
            content:
              'The ticket system has not been setup in this server. Please contact a server administrator to re-run the setup command.',
            flags: MessageFlags.Ephemeral,
          });
        }

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const catID = rows[0].category_id;
        const roleID = rows[0].role_id;
        const logID = rows[0].logging_id;

        if (!interaction.guild.members.me.permissions.has('ManageChannels')) {
          return interaction.editReply('The bot is missing `Manage Channels` permission.');
        }
        if (!interaction.guild.members.me.permissions.has('ManageRoles')) {
          return interaction.editReply('The bot is missing `Manage Roles` permission');
        }
        if (!interaction.guild.members.me.permissions.has('ManageMessages')) {
          return interaction.editReply('The bot is missing `Manage Messages` permission');
        }

        const member = await interaction.guild.members.fetch(interaction.user.id);

        const perms = [
          {
            id: interaction.user.id,
            allow: ['ViewChannel'],
          },
          {
            id: interaction.guild.members.me.id,
            allow: ['ViewChannel'],
          },
          {
            id: roleID,
            allow: ['ViewChannel'],
          },
          {
            id: interaction.guild.id,
            deny: ['ViewChannel'],
          },
        ];

        const reason = interaction.fields.getTextInputValue('reasonInput') || 'No reason specified';

        let channelName = interaction.member.displayName.toLowerCase();
        channelName = channelName.replace(/[^a-zA-Z\d:]/g, '');
        if (channelName.length === 0) {
          channelName = interaction.member.user.username.replace(/[^a-zA-Z\d:]/g, '');
          if (channelName.length === 0) {
            channelName = (Math.random().toString(36) + '00000000000000000').slice(2, 5);
          }
        }

        const tName = `ticket-${channelName}`;
        const tixChan = await interaction.guild.channels.create({
          name: tName,
          type: ChannelType.GuildText,
          parent: catID,
          permissionOverwrites: perms,
          topic: reason,
        });

        await client.db.execute(
          /* sql */
          `
            INSERT INTO
              user_tickets (server_id, channel_id, user_id)
            VALUES
              (?, ?, ?)
          `,
          [interaction.guild.id, tixChan.id, member.id],
        );

        const logEmbed = new EmbedBuilder()
          .setAuthor({ name: member.displayName, iconURL: member.user.displayAvatarURL() })
          .setTitle('New Ticket Created')
          .addFields([
            { name: 'Author', value: `${member} (${member.id})`, inline: false },
            { name: 'Channel', value: `${tixChan} \n(${tName}: ${tixChan.id})`, inline: false },
            { name: 'Reason', value: reason, inline: false },
          ])
          .setColor(interaction.settings.embedColor)
          .setTimestamp();
        const logChan = interaction.guild.channels.cache.get(logID);
        await logChan.send({ embeds: [logEmbed] }).catch(() => {});

        const chanEmbed = new EmbedBuilder()
          .setAuthor({ name: member.displayName, iconURL: member.user.displayAvatarURL() })
          .setTitle(`${member.displayName}'s Ticket`)
          .addFields([{ name: 'Reason', value: reason, inline: false }])
          .setDescription('Please wait patiently and our support team will be with you shortly.')
          .setColor(interaction.settings.embedColor)
          .setTimestamp();

        // Create the persistent close button
        const button = new ButtonBuilder()
          .setCustomId('close_ticket')
          .setLabel('Close')
          .setEmoji('🔒')
          .setStyle(ButtonStyle.Success);
        const row = new ActionRowBuilder().addComponents(button);

        const role = interaction.guild.roles.cache.get(roleID);

        if (!role.mentionable) {
          if (!tixChan.permissionsFor(client.user.id).has('MentionEveryone')) {
            await role.setMentionable(true);
            await tixChan.send({ content: role.toString(), embeds: [chanEmbed], components: [row] }).catch(() => {});
            return await role.setMentionable(false);
          }
        }

        await interaction.editReply(`Your ticket is available here: ${tixChan}`);
        const chanMessage = await tixChan
          .send({ content: role.toString(), embeds: [chanEmbed], components: [row] })
          .catch(() => {});
        return chanMessage.pin();
      }

      // Handle modal submissions for ticket closing
      if (interaction.customId === 'close_ticket_reason') {
        const [rows] = await client.db.execute(
          /* sql */ `
            SELECT
              *
            FROM
              ticket_settings
            WHERE
              server_id = ?
          `,
          [interaction.guild.id],
        );

        if (rows.length === 0) {
          return interaction.reply({
            content:
              'The ticket system has not been setup in this server. Please contact a server administrator to re-run the setup command.',
            flags: MessageFlags.Ephemeral,
          });
        }

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const roleID = rows[0].role_id;

        const role = interaction.guild.roles.cache.get(roleID);
        const [ownerRows] = await client.db.execute(
          /* sql */
          `
            SELECT
              user_id
            FROM
              user_tickets
            WHERE
              server_id = ?
              AND channel_id = ?
          `,
          [interaction.guild.id, interaction.channel.id],
        );
        const owner = ownerRows[0].user_id;

        if (owner !== interaction.user.id) {
          if (!interaction.member.roles.cache.some((r) => r.id === roleID)) {
            return interaction.editReply(`You need to be the ticket owner or a member of ${role.name} to use this.`);
          }
        }

        const reason = interaction.fields.getTextInputValue('reasonInput') || 'No reason specified';

        try {
          // Set closed_at timestamp and close reason in database (transcript will be sent when deleted)
          await client.db.execute(
            /* sql */
            `
              UPDATE user_tickets
              SET
                closed_at = NOW(),
                close_reason = ?
              WHERE
                server_id = ?
                AND channel_id = ?
            `,
            [reason, interaction.guild.id, interaction.channel.id],
          );

          // Make channel view-only
          await interaction.channel.permissionOverwrites.set(
            [
              {
                id: interaction.guild.roles.everyone.id,
                deny: ['SendMessages', 'AddReactions', 'CreatePublicThreads', 'CreatePrivateThreads'],
              },
              {
                id: owner,
                allow: ['ViewChannel', 'ReadMessageHistory'],
                deny: ['SendMessages', 'AddReactions', 'CreatePublicThreads', 'CreatePrivateThreads'],
              },
            ],
            'Ticket closed - channel set to view-only',
          );

          const timeInterval = 24 * 60 * 60 * 1000; // 24 hours in milliseconds
          const closeEmbed = new EmbedBuilder()
            .setTitle('Ticket Closed')
            .setColor(interaction.settings.embedColor)
            .addFields([
              { name: 'Reason', value: reason, inline: true },
              { name: 'Closed By', value: interaction.user.tag, inline: true },
              {
                name: 'Channel Deletion',
                value: `This channel will be deleted <t:${Math.floor((Date.now() + timeInterval) / 1000)}:R>.`,
                inline: true,
              },
              { name: 'Transcript', value: 'The transcript will be sent once the channel is deleted.', inline: true },
            ])
            .setTimestamp();

          const userEmbed = new EmbedBuilder()
            .setTitle('Ticket Successfully Closed')
            .setColor(interaction.settings.embedColor)
            .setDescription(`Your ticket has been closed for the following reason: ${reason}`)
            .setTimestamp();

          // Create action buttons for closed ticket
          const reopenButton = new ButtonBuilder()
            .setCustomId('reopen_ticket')
            .setLabel('Still Need Help?')
            .setEmoji('🔄')
            .setStyle(ButtonStyle.Primary);

          const deleteButton = new ButtonBuilder()
            .setCustomId('delete_ticket_now')
            .setLabel('Delete Now')
            .setEmoji('🗑️')
            .setStyle(ButtonStyle.Danger);

          const buttonRow = new ActionRowBuilder().addComponents(reopenButton, deleteButton);

          await interaction.channel.send({ embeds: [closeEmbed], components: [buttonRow] });
          return interaction.editReply({ embeds: [userEmbed] });
        } catch (err) {
          client.logger.error(err);
          return interaction.editReply('An error occurred while closing the ticket.');
        }
      }

      // Handle modal submit for reopening ticket with reason
      if (interaction.customId === 'reopen_ticket_reason') {
        try {
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });

          const [rows] = await client.db.execute(
            /* sql */ `
              SELECT
                *
              FROM
                ticket_settings
              WHERE
                server_id = ?
            `,
            [interaction.guild.id],
          );

          if (rows.length === 0) {
            return interaction.editReply({
              content:
                'The ticket system has not been setup in this server. Please contact a server administrator to re-run the setup command.',
            });
          }

          const roleID = rows[0].role_id;
          const [ownerRows] = await client.db.execute(
            /* sql */
            `
              SELECT
                user_id
              FROM
                user_tickets
              WHERE
                server_id = ?
                AND channel_id = ?
            `,
            [interaction.guild.id, interaction.channel.id],
          );

          const owner = ownerRows[0]?.user_id;

          if (!owner) {
            return interaction.editReply({
              content: 'This ticket does not have an owner.',
            });
          }

          if (interaction.user.id !== owner) {
            return interaction.editReply({
              content: 'Only the ticket owner can reopen this ticket.',
            });
          }

          // Clear the closed_at timestamp to mark it as reopened
          await client.db.execute(
            /* sql */
            `
              UPDATE user_tickets
              SET
                closed_at = NULL
              WHERE
                server_id = ?
                AND channel_id = ?
            `,
            [interaction.guild.id, interaction.channel.id],
          );

          // Get all members who were added to the ticket
          const [ticketMembers] = await client.db.execute(
            /* sql */
            `
              SELECT
                user_id
              FROM
                ticket_members
              WHERE
                server_id = ?
                AND channel_id = ?
            `,
            [interaction.guild.id, interaction.channel.id],
          );

          const perms = [
            {
              id: interaction.guild.roles.everyone.id,
              deny: ['ViewChannel'],
            },
            {
              id: owner,
              allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory'],
            },
            {
              id: interaction.client.user.id,
              allow: ['ViewChannel', 'SendMessages', 'ManageMessages'],
            },
            {
              id: roleID,
              allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory'],
            },
          ];

          // Add permissions for all added members
          for (const member of ticketMembers) {
            perms.push({
              id: member.user_id,
              allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory'],
            });
          }

          await interaction.channel.permissionOverwrites.set(perms, 'Ticket reopened');

          const reopenReason = interaction.fields.getTextInputValue('reopen_reason_input');

          const userEmbed = new EmbedBuilder()
            .setTitle('Ticket Reopened')
            .setAuthor({ name: interaction.user.username, iconURL: interaction.user.displayAvatarURL() })
            .setColor(interaction.settings.embedColor)
            .setDescription(`Your ticket has been reopened.`)
            .setTimestamp();

          const channelEmbed = new EmbedBuilder()
            .setTitle('Ticket Reopened')
            .setAuthor({ name: interaction.user.username, iconURL: interaction.user.displayAvatarURL() })
            .setColor(interaction.settings.embedColor)
            .addFields([{ name: 'Reason', value: reopenReason, inline: true }])
            .setTimestamp();

          // Find and edit the message with the reopen button (should be the most recent message with reopen_ticket customId)
          const messages = await interaction.channel.messages.fetch({ limit: 10 });
          const closeMessage = messages.find((msg) =>
            msg.components.some((row) => row.components.some((component) => component.customId === 'reopen_ticket')),
          );

          if (closeMessage) {
            await interaction.editReply({ embeds: [userEmbed] });
            return closeMessage.edit({ embeds: [channelEmbed], components: [] });
          }

          await interaction.channel.send({ embeds: [channelEmbed] });
          return interaction.editReply({ embeds: [userEmbed] });
        } catch (err) {
          console.error(err);
          return interaction.editReply('An error occurred while reopening the ticket.');
        }
      }

      // Handle modal submit for honeypot
      if (interaction.customId === 'honeypot') {
        await interaction.deferReply();

        const [honeyRows] = await interaction.client.db.execute(
          /* sql */ `
            SELECT
              *
            FROM
              honeypots
            WHERE
              server_id = ?
          `,
          [interaction.guild.id],
        );

        const oldConfig = honeyRows[0];
        const honeypotChannel = interaction.fields.getSelectedChannels('honeypot_channel');
        const honeypotLogChannel = interaction.fields.getSelectedChannels('honeypot_log_channel');
        const honeypotOptions = interaction.fields.getStringSelectValues('honeypot_options');
        const honeypotAction = interaction.fields.getRadioGroup('honeypot_action');

        const newChannelId = honeypotChannel?.first()?.id ?? null;
        const newLogChannelId = honeypotLogChannel?.first()?.id ?? null;
        const newOptions = Array.isArray(honeypotOptions) ? [...honeypotOptions] : [];
        const newAction = honeypotAction ?? 'softban';

        const oldOptions = oldConfig?.options
          ? typeof oldConfig.options === 'string'
            ? JSON.parse(oldConfig.options)
            : oldConfig.options
          : [];
        const normalizedOldOptions = Array.isArray(oldOptions) ? oldOptions : [];
        const oldHadRandomChannelNaming = normalizedOldOptions.some(
          (option) => option === 'random-channel-name' || option === 'random-channel-name-chaos',
        );
        const newHasRandomChannelNaming = newOptions.some(
          (option) => option === 'random-channel-name' || option === 'random-channel-name-chaos',
        );
        const oldHadReinvite = normalizedOldOptions.includes('reinvite');
        const newHasReinvite = newOptions.includes('reinvite');
        const oldChannelId = oldConfig?.channel_id ?? null;
        const activeChannelId = newChannelId || oldChannelId;
        let reinviteLink = oldConfig?.reinvite ?? null;

        if (newHasReinvite && (!oldHadReinvite || !reinviteLink || oldChannelId !== activeChannelId)) {
          reinviteLink = await createHoneypotReinvite(client, interaction, activeChannelId);
        }

        const changes = {};

        if ((oldConfig?.channel_id ?? null) !== newChannelId) {
          changes.channel_id = newChannelId;
        }

        if ((oldConfig?.log_channel_id ?? null) !== newLogChannelId) {
          changes.log_channel_id = newLogChannelId;
        }

        if ((oldConfig?.action ?? 'softban') !== newAction) {
          changes.action = newAction;
        }

        if (JSON.stringify(normalizedOldOptions.slice().sort()) !== JSON.stringify(newOptions.slice().sort())) {
          changes.options = JSON.stringify(newOptions);
        }

        if (newHasReinvite && (!oldHadReinvite || !oldConfig?.reinvite || oldChannelId !== activeChannelId)) {
          changes.reinvite = reinviteLink;
        }

        let newName = 'honeypot';
        const isChaos = newOptions.includes('random-channel-name-chaos');

        if (isChaos) {
          const length = Math.floor(Math.random() * 20) + 7;
          newName = '';
          const chars = 'abcdefghijklmnopqrstuvwxyz0123456789-';
          for (let i = 0; i < length; i++) {
            newName += chars.charAt(Math.floor(Math.random() * chars.length));
          }
        } else {
          newName = randomChannelNames[Math.floor(Math.random() * randomChannelNames.length)];
        }

        // If there is no existing configuration, insert a new row into the database
        if (!oldConfig) {
          await interaction.client.db.execute(
            /* sql */ `
              INSERT INTO
                honeypots (
                  server_id,
                  channel_id,
                  log_channel_id,
                  action,
                  reinvite,
                  options
                )
              VALUES
                (?, ?, ?, ?, ?, ?)
            `,
            [
              interaction.guild.id,
              newChannelId ?? '',
              newLogChannelId ?? '',
              newAction,
              reinviteLink,
              JSON.stringify(newOptions),
            ],
          );

          // If random channel naming is enabled on initial setup, attempt to rename immediately.
          if (newHasRandomChannelNaming) {
            const honeypotChannelObj =
              interaction.guild.channels.cache.get(newChannelId) ??
              (await interaction.guild.channels.fetch(newChannelId).catch(() => null));

            if (honeypotChannelObj) {
              try {
                await honeypotChannelObj.setName(
                  newName,
                  'Honeypot random channel name option' + (isChaos ? ' (chaos)' : ''),
                );
              } catch (error) {
                client.logger.error('Failed to rename honeypot channel on initial setup:', error);
              }
            }
          }

          if (newAction !== 'disabled' && newOptions.includes('no-warning-message')) {
            const honeypotChannelObj = interaction.guild.channels.cache.get(newChannelId);
            if (honeypotChannelObj) {
              try {
                const textDisplay = new TextDisplayBuilder().setContent(`
          ## Welcome to the honeypot channel! 
          - Any user that sends a message in this channel will be **automatically ${newAction === 'softban' ? 'softbanned**' + ' (banned and instantly unbanned to delete last 1hr messages)' : 'banned**' + ' (banned to delete last 1hr of messages)'} 
          - You can customize this and more with the /honeypot command
          - **Tips for maximum effectiveness:**
            - Rename this channel to something unique (e.g., \`${newName}\`) so bots can’t easily guess and blacklist it
            - Keep it near the top of your channel list - bots often target the first few channels
            - Make sure the bots' highest role is set above any self-assignable roles, so it can act on all users

          -# This message will self destruct <t:${Math.floor((Date.now() + 5 * 60 * 1000) / 1000)}:R>
          `);

                const message = await honeypotChannelObj.send({
                  flags: MessageFlags.IsComponentsV2,
                  components: [textDisplay],
                });

                setTimeout(
                  async () => {
                    try {
                      await message.delete();
                    } catch {
                      // Ignore errors if the message was already deleted
                    }
                  },
                  5 * 60 * 1000,
                );
              } catch (error) {
                console.error('Failed to send honeypot warning message:', error);
              }
            }
          } else {
            const honeypotChannelObj = interaction.guild.channels.cache.get(newChannelId);
            if (!honeypotChannelObj) {
              return interaction.editReply({ content: 'Honeypot channel not found. Please re-run the command.' });
            }

            try {
              let buttonLabel;

              if (newAction === 'softban') {
                buttonLabel = 'Kicks: 0';
              } else if (newAction === 'ban') {
                buttonLabel = 'Bans: 0';
              }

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
                    `This channel is used to catch spam bots. Any messages sent here will result in a ${newAction === 'softban' ? '**softban**' : '**ban**'}.`,
                  ),
                )
                .setThumbnailAccessory(
                  new ThumbnailBuilder({ media: { url: 'https://i.cisn.xyz/piqe4/xUyEwura01/raw.png' } }),
                );

              const container = new ContainerBuilder()
                .addSectionComponents(sectionThumb)
                .addActionRowComponents(honeypotButton);

              const warningMessage = await honeypotChannelObj.send({
                flags: MessageFlags.IsComponentsV2,
                components: [container],
              });

              // Store the warning message ID in the database for future reference
              await client.db.execute(
                /* sql */ `
                  UPDATE honeypots
                  SET
                    warning_message_id = ?
                  WHERE
                    server_id = ?
                `,
                [warningMessage.id, interaction.guild.id],
              );

              const textDisplay = new TextDisplayBuilder().setContent(`
          ## Welcome to the honeypot channel! 
          - Any user that sends a message in this channel will be **automatically ${newAction === 'softban' ? 'softbanned**' + ' (banned and instantly unbanned to delete last 1hr messages)' : 'banned**' + ' (banned to delete last 1hr of messages)'} 
          - You can customize this and more with the /honeypot command
          - **Tips for maximum effectiveness:**
            - Rename this channel to something unique (e.g., \`${newName}\`) so bots can’t easily guess and blacklist it
            - Keep it near the top of your channel list - bots often target the first few channels
            - Make sure the bots' highest role is set above any self-assignable roles, so it can act on all users

          -# This message will self destruct <t:${Math.floor((Date.now() + 5 * 60 * 1000) / 1000)}:R>
          `);

              const message = await honeypotChannelObj.send({
                flags: MessageFlags.IsComponentsV2,
                components: [textDisplay],
              });

              setTimeout(
                async () => {
                  try {
                    await message.delete();
                  } catch (error) {
                    console.error(error);
                    // Ignore errors if the message was already deleted
                  }
                },
                5 * 60 * 1000,
              );
            } catch (error) {
              console.error('Failed to send honeypot warning message:', error);
              return interaction.editReply({
                content: 'Failed to send honeypot warning message. Please check bot permissions.',
              });
            }
          }

          return interaction.editReply({
            content: stripIndents`Honeypot settings created.
          -# - Channel: ${newChannelId ? `<#${newChannelId}>` : 'No channel set'}
          -# - Log Channel: ${newLogChannelId ? `<#${newLogChannelId}>` : 'No log channel set'}
          -# - Action: \`${newAction}\`
          -# - Options: \`${newOptions.length > 0 ? newOptions.join(', ') : 'None'}\``,
          });
        }

        if (Object.keys(changes).length === 0) {
          return interaction.editReply({ content: 'No honeypot settings were changed.' });
        }

        const oldHadChaos = normalizedOldOptions.includes('random-channel-name-chaos');

        // If the change includes the channel rename option, rename the channel immediately when enabling it
        // or when switching between regular and chaos naming.
        if (newAction !== 'disabled') {
          if (changes.options && newHasRandomChannelNaming && (!oldHadRandomChannelNaming || oldHadChaos !== isChaos)) {
            const honeypotChannelObj = interaction.guild.channels.cache.get(newChannelId);

            if (honeypotChannelObj) {
              try {
                await honeypotChannelObj.setName(
                  newName,
                  'Honeypot random channel name option' + (isChaos ? ' (chaos)' : ''),
                );
              } catch (error) {
                console.error('Failed to rename honeypot channel:', error);
              }
            }
          }
        }

        const columns = Object.keys(changes)
          .map((key) => `${key} = ?`)
          .join(', ');
        const values = Object.values(changes);

        await interaction.client.db.execute(
          /* sql */ `
            UPDATE honeypots
            SET
              ${columns}
            WHERE
              server_id = ?
          `,
          [...values, interaction.guild.id],
        );

        if (newAction !== 'disabled' && !newOptions.includes('no-warning-message')) {
          const honeypotChannelId = newChannelId || oldConfig.channel_id;
          const honeypotChannelObj =
            interaction.guild.channels.cache.get(honeypotChannelId) ??
            (await interaction.guild.channels.fetch(honeypotChannelId).catch(() => null));

          if (honeypotChannelObj) {
            let warningMessageExists = false;
            let existingWarningMessage = null;
            if (oldConfig.warning_message_id) {
              existingWarningMessage = await honeypotChannelObj.messages
                .fetch(oldConfig.warning_message_id)
                .catch(() => null);
              if (existingWarningMessage) {
                warningMessageExists = true;
              }
            }

            const [updatedRows] = await client.db.execute(
              /* sql */ `
                SELECT
                  trigger_count
                FROM
                  honeypots
                WHERE
                  server_id = ?
              `,
              [interaction.guild.id],
            );
            const triggerCount = updatedRows[0]?.trigger_count ?? 0;

            const buttonLabel = newAction === 'ban' ? `Bans: ${triggerCount}` : `Kicks: ${triggerCount}`;
            const actionText = newAction === 'ban' ? '**ban**' : '**softban**';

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
                new ThumbnailBuilder({ media: { url: 'https://i.cisn.xyz/piqe4/xUyEwura01/raw.png' } }),
              );

            const container = new ContainerBuilder()
              .addSectionComponents(sectionThumb)
              .addActionRowComponents(honeypotButton);

            if (!warningMessageExists) {
              try {
                const warningMessage = await honeypotChannelObj.send({
                  flags: MessageFlags.IsComponentsV2,
                  components: [container],
                });

                await client.db.execute(
                  /* sql */ `
                    UPDATE honeypots
                    SET
                      warning_message_id = ?
                    WHERE
                      server_id = ?
                  `,
                  [warningMessage.id, interaction.guild.id],
                );
              } catch (error) {
                console.error('Failed to send honeypot warning message:', error);
              }
            } else if (warningMessageExists && changes.action) {
              try {
                await existingWarningMessage.edit({
                  components: [container],
                });
              } catch (error) {
                console.error('Failed to update honeypot warning message:', error);
              }
            }
          }
        } else if (newAction !== 'disabled' && newOptions.includes('no-warning-message')) {
          const honeypotChannelId = oldConfig.channel_id;
          const honeypotChannelObj =
            interaction.guild.channels.cache.get(honeypotChannelId) ??
            (await interaction.guild.channels.fetch(honeypotChannelId).catch(() => null));

          if (honeypotChannelObj && oldConfig.warning_message_id) {
            const existingWarningMessage = await honeypotChannelObj.messages
              .fetch(oldConfig.warning_message_id)
              .catch(() => null);

            if (existingWarningMessage) {
              try {
                await existingWarningMessage.delete();
                await client.db.execute(
                  /* sql */ `
                    UPDATE honeypots
                    SET
                      warning_message_id = NULL
                    WHERE
                      server_id = ?
                  `,
                  [interaction.guild.id],
                );
              } catch (error) {
                console.error('Failed to delete honeypot warning message:', error);
              }
            }
          }
        }

        return interaction.editReply({
          content: stripIndents`Honeypot settings updated.
          -# - Channel: ${newChannelId ? `<#${newChannelId}>` : 'No channel set'}
          -# - Log Channel: ${newLogChannelId ? `<#${newLogChannelId}>` : 'No log channel set'}
          -# - Action: \`${newAction}\`
          -# - Options: \`${newOptions.length > 0 ? newOptions.join(', ') : 'None'}\``,
        });
      }
    }
  } catch (error) {
    console.error('Failure inside interactionCreate handler:', error);
  }
}
