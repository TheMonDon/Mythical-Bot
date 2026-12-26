const Command = require('../../base/Command.js');

class Chatbot extends Command {
  constructor(client) {
    super(client, {
      name: 'chatbot',
      description: 'Enable or disable chatbot for a server',
      category: 'Bot Admin',
      permLevel: 'Bot Admin',
      usage: 'chatbot <enable|disable> <server_id>',
      examples: ['chatbot enable 12345678901234567', 'chatbot disable 12345678901234567'],
      requiredArgs: 2,
    });
  }

  async run(msg, [action, target]) {
    const normalizedAction = action?.toLowerCase();
    const id = target?.replace(/^<@!?|>$/g, '');

    if (!/^\d{17,20}$/.test(id || '')) {
      return this.client.util.errorEmbed(msg, 'Provide a valid Discord server ID.', 'Invalid ID');
    }

    if (!['enable', 'disable'].includes(normalizedAction)) {
      return this.client.util.errorEmbed(msg, `${msg.settings?.prefix || ''}${this.help.usage}`, 'Incorrect Usage');
    }

    const enabled = normalizedAction === 'enable';

    await this.client.db.execute(
      /* sql */ `
        INSERT INTO
          server_settings (server_id, chatbot)
        VALUES
          (?, ?) ON DUPLICATE KEY
        UPDATE chatbot =
        VALUES
          (chatbot)
      `,
      [id, enabled],
    );

    return msg.channel.send(`Chatbot has been ${normalizedAction}d for server \`${id}\`.`);
  }
}

module.exports = Chatbot;
