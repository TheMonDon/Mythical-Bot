const Command = require('../../base/Command.js');

class SavePlaylist extends Command {
  constructor(client) {
    super(client, {
      name: 'save-playlist',
      description: 'Saves the current queue into your own playlist',
      category: 'Playlists',
      usage: 'save-playlist <Playlist Name>',
      aliases: ['saveplaylist'],
      requiredArgs: 1,
      guildOnly: true,
    });
  }

  async run(msg, args) {
    const player = this.client.lavalink.getPlayer(msg.guild.id);

    if (!player || player.queue.tracks.length < 1) {
      return this.client.util.errorEmbed(msg, 'There are no tracks in the queue to save to a playlist.');
    }

    const playlistName = args.join(' ').trim();

    if (playlistName.length === 0 || playlistName.length >= 50) {
      return this.client.util.errorEmbed(msg, 'Please provide a valid playlist name (1-50 characters).');
    }

    if (!/^[a-zA-Z0-9 ]+$/.test(playlistName)) {
      return this.client.util.errorEmbed(msg, 'Playlist names can only contain letters, numbers, and spaces.');
    }

    const [playlistRows] = await this.client.db.execute(
      /* sql */ `
        SELECT
          *
        FROM
          user_playlists
        WHERE
          user_id = ?
      `,
      [msg.author.id],
    );

    const [userSettingsRows] = await this.client.db.execute(
      /* sql */ `
        SELECT
          premium
        FROM
          user_settings
        WHERE
          user_id = ?
      `,
      [msg.author.id],
    );

    const premiumStatus = userSettingsRows[0]?.premium === 1;
    let maxPlaylists = 2; // Default max playlists for non-premium users
    if (premiumStatus) {
      maxPlaylists = 10; // Increase max playlists for premium users
    }

    let currentPlaylists = [];
    if (playlistRows.length) {
      const storedPlaylists = playlistRows[0].playlists;
      currentPlaylists = typeof storedPlaylists === 'string' ? JSON.parse(storedPlaylists) : storedPlaylists;
    }

    if (currentPlaylists.some((p) => p.name === playlistName)) {
      return this.client.util.errorEmbed(msg, 'You already have a playlist with that name.');
    }

    if (currentPlaylists.length >= maxPlaylists) {
      return this.client.util.errorEmbed(
        msg,
        `You have reached the maximum number of playlists allowed (${maxPlaylists}). ${premiumStatus ? '' : 'Consider upgrading to premium for more playlists.'}`,
      );
    }

    const { v4: uuidv4 } = await import('uuid');
    const newPlaylist = {
      id: uuidv4(),
      name: playlistName,
      createdAt: new Date().toISOString(),
      tracks: player.queue.tracks,
    };

    try {
      currentPlaylists.push(newPlaylist);
      await this.client.db.execute(
        /* sql */
        `
          INSERT INTO
            user_playlists (user_id, playlists)
          VALUES
            (?, ?) ON DUPLICATE KEY
          UPDATE playlists =
          VALUES
            (playlists)
        `,
        [msg.author.id, JSON.stringify(currentPlaylists)],
      );

      return msg.channel.send(
        `I have successfully created the playlist \`${playlistName}\` with ${player.queue.tracks.length} tracks. You can play it using the \`load-playlist\` command. (${currentPlaylists.length}/${maxPlaylists})`,
      );
    } catch (error) {
      console.error('Save Playlist Error:', error);
      return msg.channel.send(`An error occurred while saving your playlist: ${error.message}`);
    }
  }
}

module.exports = SavePlaylist;
