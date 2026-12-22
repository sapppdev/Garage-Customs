import {
    SlashCommandBuilder,
    PermissionFlagsBits,
    ChannelType,
    MessageFlags,
    ThreadAutoArchiveDuration,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    ActionRowBuilder,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    ChannelSelectMenuBuilder,
    ButtonBuilder,
    ButtonStyle,
    ComponentType
} from 'discord.js';

const MAX_IMAGES = 4;
const COLLECTOR_TIMEOUT_MS = 5 * 60 * 1000;
const PAGE_SIZE = 25;
const UNCATEGORIZED_ID = '__uncategorized__';
const MB = 1024 * 1024;
const IMAGE_EXT_REGEX = /\.(png|jpe?g|gif|webp)$/i;

const SUPPORTED_TARGET_TYPES = [
    ChannelType.GuildText,
    ChannelType.GuildAnnouncement,
    ChannelType.GuildForum
];

// Prevent overlapping image-collection sessions for the same user in a guild
const activeShowcases = new Set();

function truncate(str, max = 100) {
    if (!str) return '';
    return str.length > max ? `${str.slice(0, max - 1)}…` : str;
}

function getMaxFileSize(guild) {
    if (guild?.premiumTier === 3) return 100 * MB;
    if (guild?.premiumTier === 2) return 50 * MB;
    return 10 * MB;
}

function getChannelTypeMeta(type) {
    if (type === ChannelType.GuildForum) {
        return { emoji: '📋', label: 'Forum Thread' };
    }
    if (type === ChannelType.GuildAnnouncement) {
        return { emoji: '📢', label: 'Announcement' };
    }
    return { emoji: '💬', label: 'Text Channel' };
}

function canBotPostInChannel(channel, botMember) {
    if (!channel || !botMember) return false;
    if (!SUPPORTED_TARGET_TYPES.includes(channel.type)) return false;

    const perms = channel.permissionsFor(botMember);
    if (!perms) return false;

    if (channel.type === ChannelType.GuildForum) {
        return perms.has([
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.CreatePublicThreads,
            PermissionFlagsBits.SendMessagesInThreads,
            PermissionFlagsBits.AttachFiles
        ]);
    }

    return perms.has([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.AttachFiles
    ]);
}

function canMemberViewChannel(channel, member) {
    if (!channel || !member) return true;
    const perms = channel.permissionsFor(member);
    return perms ? perms.has(PermissionFlagsBits.ViewChannel) : true;
}

function formatTargetLabel(channel) {
    const parentName = channel.parent?.name;
    return parentName ? `${parentName} › <#${channel.id}>` : `<#${channel.id}>`;
}

function isImageAttachment(att) {
    if (att.contentType && att.contentType.startsWith('image/')) return true;
    return IMAGE_EXT_REGEX.test(att.name || '');
}

function buildCategoryGroups(guild, botMember, member) {
    const postableChannels = Array.from(guild.channels.cache.values())
        .filter(ch => canBotPostInChannel(ch, botMember) && canMemberViewChannel(ch, member))
        .sort((a, b) => (a.rawPosition ?? a.position ?? 0) - (b.rawPosition ?? b.position ?? 0));

    const categoryMap = new Map();

    for (const ch of postableChannels) {
        const key = ch.parentId || UNCATEGORIZED_ID;
        if (!categoryMap.has(key)) {
            const parent = ch.parent;
            categoryMap.set(key, {
                id: key,
                name: parent ? parent.name : 'No Category',
                position: parent ? (parent.rawPosition ?? parent.position ?? 0) : Number.MAX_SAFE_INTEGER,
                channels: []
            });
        }
        categoryMap.get(key).channels.push(ch);
    }

    return Array.from(categoryMap.values()).sort((a, b) => a.position - b.position);
}

function buildCategoryView(interactionId, groups, page, titlePreview) {
    const totalPages = Math.max(1, Math.ceil(groups.length / PAGE_SIZE));
    const safePage = Math.min(Math.max(0, page), totalPages - 1);
    const slice = groups.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

    const selectMenu = new StringSelectMenuBuilder()
        .setCustomId(`showcase_cat_${interactionId}`)
        .setPlaceholder('Pumili ng category...')
        .addOptions(
            slice.map(group => {
                const count = group.channels.length;
                return new StringSelectMenuOptionBuilder()
                    .setLabel(truncate(group.name, 100))
                    .setValue(group.id)
                    .setDescription(truncate(`${count} channel${count === 1 ? '' : 's'} available`, 100))
                    .setEmoji(group.id === UNCATEGORIZED_ID ? '📂' : '🗂️');
            })
        );

    const actionRow = new ActionRowBuilder();
    if (totalPages > 1) {
        actionRow.addComponents(
            new ButtonBuilder()
                .setCustomId(`showcase_cat_prev_${interactionId}`)
                .setLabel('Prev')
                .setEmoji('⬅️')
                .setStyle(ButtonStyle.Secondary)
                .setDisabled(safePage === 0),
            new ButtonBuilder()
                .setCustomId(`showcase_cat_next_${interactionId}`)
                .setLabel('Next')
                .setEmoji('➡️')
                .setStyle(ButtonStyle.Secondary)
                .setDisabled(safePage >= totalPages - 1)
        );
    }
    actionRow.addComponents(
        new ButtonBuilder()
            .setCustomId(`showcase_search_${interactionId}`)
            .setLabel('Search Channel')
            .setEmoji('🔎')
            .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
            .setCustomId(`showcase_cancel_${interactionId}`)
            .setLabel('Cancel')
            .setEmoji('✖️')
            .setStyle(ButtonStyle.Danger)
    );

    const pageNote = totalPages > 1 ? ` (Page ${safePage + 1}/${totalPages})` : '';
    return {
        content:
            `📍 **Step 2/3 — Pumili ng target category**${pageNote}\n\n` +
            `Title: **${titlePreview}**\n` +
            `Piliin muna ang category (o i-click ang **Search Channel** para direktang maghanap).`,
        components: [new ActionRowBuilder().addComponents(selectMenu), actionRow]
    };
}

function buildChannelView(interactionId, group, page, titlePreview) {
    const totalPages = Math.max(1, Math.ceil(group.channels.length / PAGE_SIZE));
    const safePage = Math.min(Math.max(0, page), totalPages - 1);
    const slice = group.channels.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

    const selectMenu = new StringSelectMenuBuilder()
        .setCustomId(`showcase_ch_${interactionId}`)
        .setPlaceholder(`Pumili ng channel sa ${truncate(group.name, 70)}...`)
        .addOptions(
            slice.map(ch => {
                const meta = getChannelTypeMeta(ch.type);
                return new StringSelectMenuOptionBuilder()
                    .setLabel(truncate(`#${ch.name}`, 100))
                    .setValue(ch.id)
                    .setDescription(truncate(meta.label, 100))
                    .setEmoji(meta.emoji);
            })
        );

    const actionRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`showcase_back_${interactionId}`)
            .setLabel('Back')
            .setEmoji('⬅️')
            .setStyle(ButtonStyle.Secondary)
    );

    if (totalPages > 1) {
        actionRow.addComponents(
            new ButtonBuilder()
                .setCustomId(`showcase_ch_prev_${interactionId}`)
                .setLabel('Prev')
                .setStyle(ButtonStyle.Secondary)
                .setDisabled(safePage === 0),
            new ButtonBuilder()
                .setCustomId(`showcase_ch_next_${interactionId}`)
                .setLabel('Next')
                .setStyle(ButtonStyle.Secondary)
                .setDisabled(safePage >= totalPages - 1)
        );
    }

    actionRow.addComponents(
        new ButtonBuilder()
            .setCustomId(`showcase_cancel_${interactionId}`)
            .setLabel('Cancel')
            .setEmoji('✖️')
            .setStyle(ButtonStyle.Danger)
    );

    const pageNote = totalPages > 1 ? ` (Page ${safePage + 1}/${totalPages})` : '';
    return {
        content:
            `📍 **Step 2/3 — Pumili ng channel sa \`${group.name}\`**${pageNote}\n\n` +
            `Title: **${titlePreview}**`,
        components: [new ActionRowBuilder().addComponents(selectMenu), actionRow]
    };
}

function buildDirectSearchView(interactionId, titlePreview, warningText = '') {
    const channelMenu = new ChannelSelectMenuBuilder()
        .setCustomId(`showcase_ch_direct_${interactionId}`)
        .setPlaceholder('Maghanap o pumili ng target channel...')
        .setChannelTypes(SUPPORTED_TARGET_TYPES);

    const actionRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`showcase_back_${interactionId}`)
            .setLabel('Categories')
            .setEmoji('⬅️')
            .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
            .setCustomId(`showcase_cancel_${interactionId}`)
            .setLabel('Cancel')
            .setEmoji('✖️')
            .setStyle(ButtonStyle.Danger)
    );

    const warning = warningText ? `\n\n${warningText}` : '';
    return {
        content:
            `🔎 **Step 2/3 — Maghanap ng target channel**\n\n` +
            `Title: **${titlePreview}**\n` +
            `I-type ang pangalan ng channel (e.g., \`offroad\`) para piliin kung saan ipo-post.` +
            warning,
        components: [new ActionRowBuilder().addComponents(channelMenu), actionRow]
    };
}

function selectTargetChannel({
    replyMessage,
    interactionId,
    userId,
    guild,
    botMember,
    member,
    groups,
    titlePreview
}) {
    return new Promise((resolve) => {
        let mode = 'category';
        let catPage = 0;
        let chPage = 0;
        let selectedGroup = null;
        let settled = false;

        const collector = replyMessage.createMessageComponentCollector({
            time: COLLECTOR_TIMEOUT_MS
        });

        const finish = (result) => {
            if (settled) return;
            settled = true;
            collector.stop('resolved');
            resolve(result);
        };

        collector.on('collect', async (i) => {
            if (i.user.id !== userId) {
                await i.reply({
                    content: '❌ Para lang sa nag-run ng `/showcase` ang menu na ito.',
                    flags: MessageFlags.Ephemeral
                }).catch(() => {});
                return;
            }

            try {
                if (i.customId === `showcase_cancel_${interactionId}`) {
                    finish({ status: 'cancelled', componentInteraction: i });
                    return;
                }

                if (i.customId === `showcase_back_${interactionId}`) {
                    mode = 'category';
                    selectedGroup = null;
                    chPage = 0;
                    await i.update(buildCategoryView(interactionId, groups, catPage, titlePreview));
                    return;
                }

                if (i.customId === `showcase_search_${interactionId}`) {
                    mode = 'search';
                    await i.update(buildDirectSearchView(interactionId, titlePreview));
                    return;
                }

                if (i.customId === `showcase_cat_prev_${interactionId}` && mode === 'category') {
                    catPage = Math.max(0, catPage - 1);
                    await i.update(buildCategoryView(interactionId, groups, catPage, titlePreview));
                    return;
                }
                if (i.customId === `showcase_cat_next_${interactionId}` && mode === 'category') {
                    catPage += 1;
                    await i.update(buildCategoryView(interactionId, groups, catPage, titlePreview));
                    return;
                }

                if (i.customId === `showcase_ch_prev_${interactionId}` && selectedGroup) {
                    chPage = Math.max(0, chPage - 1);
                    await i.update(buildChannelView(interactionId, selectedGroup, chPage, titlePreview));
                    return;
                }
                if (i.customId === `showcase_ch_next_${interactionId}` && selectedGroup) {
                    chPage += 1;
                    await i.update(buildChannelView(interactionId, selectedGroup, chPage, titlePreview));
                    return;
                }

                if (i.customId === `showcase_cat_${interactionId}` && i.isStringSelectMenu()) {
                    const groupId = i.values[0];
                    const group = groups.find(g => g.id === groupId);
                    if (!group) {
                        await i.update(buildCategoryView(interactionId, groups, catPage, titlePreview));
                        return;
                    }
                    mode = 'channel';
                    selectedGroup = group;
                    chPage = 0;
                    await i.update(buildChannelView(interactionId, selectedGroup, chPage, titlePreview));
                    return;
                }

                if (i.customId === `showcase_ch_${interactionId}` && i.isStringSelectMenu()) {
                    const channelId = i.values[0];
                    const target = guild.channels.cache.get(channelId)
                        || await guild.channels.fetch(channelId).catch(() => null);

                    if (!canBotPostInChannel(target, botMember)) {
                        await i.update(
                            buildChannelView(interactionId, selectedGroup, chPage, titlePreview)
                        );
                        await i.followUp({
                            content: '❌ Wala akong permission mag-post ng showcase sa napiling channel.',
                            flags: MessageFlags.Ephemeral
                        }).catch(() => {});
                        return;
                    }

                    finish({ status: 'selected', channel: target, componentInteraction: i });
                    return;
                }

                if (i.customId === `showcase_ch_direct_${interactionId}` && i.isChannelSelectMenu()) {
                    const channelId = i.values[0];
                    const target = guild.channels.cache.get(channelId)
                        || await guild.channels.fetch(channelId).catch(() => null);

                    if (!target || !SUPPORTED_TARGET_TYPES.includes(target.type)) {
                        await i.update(
                            buildDirectSearchView(
                                interactionId,
                                titlePreview,
                                '⚠️ Text, Announcement, o Forum channel lang ang puwedeng piliin.'
                            )
                        );
                        return;
                    }

                    if (!canMemberViewChannel(target, member)) {
                        await i.update(
                            buildDirectSearchView(
                                interactionId,
                                titlePreview,
                                `⚠️ Wala kang access na makita ang <#${target.id}>.`
                            )
                        );
                        return;
                    }

                    if (!canBotPostInChannel(target, botMember)) {
                        const needed = target.type === ChannelType.GuildForum
                            ? 'View Channel, Create Public Threads, Send Messages in Threads, at Attach Files'
                            : 'View Channel, Send Messages, at Attach Files';
                        await i.update(
                            buildDirectSearchView(
                                interactionId,
                                titlePreview,
                                `⚠️ Kulang ako ng permission sa <#${target.id}> (kailangan: ${needed}).`
                            )
                        );
                        return;
                    }

                    finish({ status: 'selected', channel: target, componentInteraction: i });
                }
            } catch (err) {
                finish({ status: 'error', error: err });
            }
        });

        collector.on('end', (_collected, reason) => {
            if (!settled && reason === 'time') {
                finish({ status: 'timeout' });
            }
        });
    });
}

function collectImageMessage({
    sourceChannel,
    replyMessage,
    interactionId,
    userId,
    modalInteraction,
    maxFileSize
}) {
    return new Promise((resolve) => {
        let settled = false;

        const msgCollector = sourceChannel.createMessageCollector({
            filter: (msg) => msg.author.id === userId,
            time: COLLECTOR_TIMEOUT_MS
        });

        const btnCollector = replyMessage.createMessageComponentCollector({
            componentType: ComponentType.Button,
            time: COLLECTOR_TIMEOUT_MS
        });

        const finish = (result) => {
            if (settled) return;
            settled = true;
            msgCollector.stop('resolved');
            btnCollector.stop('resolved');
            resolve(result);
        };

        btnCollector.on('collect', async (i) => {
            if (i.user.id !== userId) {
                await i.reply({
                    content: '❌ Para lang sa nag-run ng `/showcase` ang button na ito.',
                    flags: MessageFlags.Ephemeral
                }).catch(() => {});
                return;
            }
            if (i.customId === `showcase_cancel_${interactionId}`) {
                finish({ status: 'cancelled', componentInteraction: i });
            }
        });

        msgCollector.on('collect', async (msg) => {
            const lower = msg.content.toLowerCase().trim();

            if (lower === 'cancel' || lower === 'done') {
                await msg.delete().catch(() => {});
                finish({ status: 'cancelled' });
                return;
            }

            if (msg.attachments.size === 0) {
                await modalInteraction.followUp({
                    content: '⚠️ Walang nakitang larawan sa message mo. Mag-send ng **1 hanggang 4 na image attachments** dito (o i-click ang **Cancel**).',
                    flags: MessageFlags.Ephemeral
                }).catch(() => {});
                return;
            }

            const imageAttachments = msg.attachments.filter(isImageAttachment);

            if (imageAttachments.size === 0) {
                await modalInteraction.followUp({
                    content: '⚠️ Image file lang ang tinatanggap (PNG, JPG, GIF, WEBP). Pakisubukan ulit o i-click ang **Cancel**.',
                    flags: MessageFlags.Ephemeral
                }).catch(() => {});
                return;
            }

            const totalImageCount = imageAttachments.size;
            const selectedImages = Array.from(imageAttachments.values()).slice(0, MAX_IMAGES);

            const oversized = selectedImages.find(att => att.size > maxFileSize);
            if (oversized) {
                const sizeMB = (oversized.size / MB).toFixed(2);
                const limitMB = Math.round(maxFileSize / MB);
                await modalInteraction.followUp({
                    content:
                        `⚠️ Masyadong malaki ang **${oversized.name}** (${sizeMB} MB).\n` +
                        `Server limit: **${limitMB} MB** per file. Pakiliitan at mag-send ulit.`,
                    flags: MessageFlags.Ephemeral
                }).catch(() => {});
                return;
            }

            finish({
                status: 'collected',
                message: msg,
                selectedImages,
                totalImageCount
            });
        });

        msgCollector.on('end', (_collected, reason) => {
            if (!settled && reason === 'time') {
                finish({ status: 'timeout' });
            }
        });
    });
}

export default {
    data: new SlashCommandBuilder()
        .setName('showcase')
        .setDescription('Mag-post ng car showcase mula sa admin channel papunta sa napiling channel')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
        .addChannelOption(option =>
            option
                .setName('channel')
                .setDescription('Optional: direktang target channel (iwanang blanko para mamili ng category/channel)')
                .addChannelTypes(...SUPPORTED_TARGET_TYPES)
                .setRequired(false)
        ),

    category: 'Showcase',
    slashOnly: true,

    async execute(interaction) {
        if (!interaction.inGuild() || !interaction.guild) {
            return interaction.reply({
                content: '❌ Sa loob ng server lang puwedeng gamitin ang `/showcase`.',
                flags: MessageFlags.Ephemeral
            });
        }

        const sourceChannel = interaction.channel;
        if (!sourceChannel || !sourceChannel.isTextBased() || sourceChannel.type === ChannelType.GuildForum) {
            return interaction.reply({
                content:
                    '❌ Patakbuhin ang `/showcase` sa isang **admin / text channel** (hindi sa Forum channel),\n' +
                    'tapos doon ka mamili ng target category/channel para hindi makita ang real account mo.',
                flags: MessageFlags.Ephemeral
            });
        }

        const preselectedChannel = interaction.options.getChannel('channel');

        // --- STEP 1: Modal para sa Title at Description ---
        const modal = new ModalBuilder()
            .setCustomId(`showcase_modal_${interaction.id}`)
            .setTitle('Showcase');

        const titleInput = new TextInputBuilder()
            .setCustomId('showcase_title')
            .setLabel('🚗 Pamagat (optional)')
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('e.g., Honda Civic FD2 Type R')
            .setRequired(false)
            .setMaxLength(100);

        const descInput = new TextInputBuilder()
            .setCustomId('showcase_description')
            .setLabel('📝 Detalye (optional)')
            .setStyle(TextInputStyle.Paragraph)
            .setPlaceholder(
                '🔧 4 Spoiler\n' +
                '🔧 2 Front Bumper\n' +
                '🔧 1 Exhaust\n\n' +
                'Wheels\n' +
                '🛞 RAYS Volk Racing TE37'
            )
            .setRequired(false)
            .setMaxLength(1900);

        modal.addComponents(
            new ActionRowBuilder().addComponents(titleInput),
            new ActionRowBuilder().addComponents(descInput)
        );

        await interaction.showModal(modal);

        let modalInteraction;
        try {
            modalInteraction = await interaction.awaitModalSubmit({
                filter: (i) =>
                    i.customId === `showcase_modal_${interaction.id}` &&
                    i.user.id === interaction.user.id,
                time: COLLECTOR_TIMEOUT_MS
            });
        } catch (error) {
            if (error?.code !== 'InteractionCollectorError') {
                console.error('Showcase modal error:', error);
            }
            return;
        }

        await modalInteraction.deferReply({ flags: MessageFlags.Ephemeral });

        const sessionKey = `${interaction.guildId}:${interaction.user.id}`;
        if (activeShowcases.has(sessionKey)) {
            return modalInteraction.editReply({
                content: '⚠️ May active ka pang `/showcase` session. Tapusin o i-cancel muna iyon bago magsimula ng bago.'
            });
        }

        activeShowcases.add(sessionKey);

        try {
            const title = modalInteraction.fields.getTextInputValue('showcase_title').trim();
            const description = modalInteraction.fields.getTextInputValue('showcase_description').trim();
            const titlePreview = title || '(no title)';

            const botMember = interaction.guild.members.me
                || await interaction.guild.members.fetchMe();

            // --- STEP 2: Piliin ang Target Category / Channel ---
            let targetChannel = preselectedChannel;
            let uploadPromptInteraction = null;

            if (targetChannel) {
                if (!canMemberViewChannel(targetChannel, interaction.member)) {
                    return modalInteraction.editReply({
                        content: `❌ Wala kang access na makita ang <#${targetChannel.id}>.`
                    });
                }
                if (!canBotPostInChannel(targetChannel, botMember)) {
                    return modalInteraction.editReply({
                        content: `❌ Kulang ako ng permission mag-post ng showcase sa <#${targetChannel.id}>.`
                    });
                }
            } else {
                const groups = buildCategoryGroups(interaction.guild, botMember, interaction.member);
                if (groups.length === 0) {
                    return modalInteraction.editReply({
                        content: '❌ Walang nahanap na channel kung saan puwede akong mag-post ng showcase. I-check ang bot permissions.'
                    });
                }

                const pickerMessage = await modalInteraction.editReply(
                    buildCategoryView(interaction.id, groups, 0, titlePreview)
                );

                const selection = await selectTargetChannel({
                    replyMessage: pickerMessage,
                    interactionId: interaction.id,
                    userId: interaction.user.id,
                    guild: interaction.guild,
                    botMember,
                    member: interaction.member,
                    groups,
                    titlePreview
                });

                if (selection.status === 'cancelled') {
                    const payload = {
                        content: '⏹️ Cancelled: Walang nai-post na showcase.',
                        components: []
                    };
                    if (selection.componentInteraction) {
                        await selection.componentInteraction.update(payload).catch(() => {});
                    } else {
                        await modalInteraction.editReply(payload).catch(() => {});
                    }
                    return;
                }

                if (selection.status === 'timeout') {
                    return modalInteraction.editReply({
                        content: '⏳ Timeout: Hindi ka nakapili ng target channel sa loob ng 5 minuto.',
                        components: []
                    }).catch(() => {});
                }

                if (selection.status === 'error') {
                    throw selection.error;
                }

                targetChannel = selection.channel;
                uploadPromptInteraction = selection.componentInteraction;
            }

            // --- STEP 3: I-upload ang mga larawan dito sa Admin Channel ---
            const targetMeta = getChannelTypeMeta(targetChannel.type);
            const targetLabel = formatTargetLabel(targetChannel);
            const sameChannelWarning = targetChannel.id === sourceChannel.id
                ? '\n⚠️ *Tip: Para hindi makita ang real account mo, patakbuhin ang `/showcase` sa private admin channel.*'
                : `\n🔒 *Hindi makikita sa <#${targetChannel.id}> ang real account mo.*`;

            const cancelRow = new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId(`showcase_cancel_${interaction.id}`)
                    .setLabel('Cancel')
                    .setEmoji('✖️')
                    .setStyle(ButtonStyle.Danger)
            );

            const uploadPromptPayload = {
                content:
                    `📸 **Step 3/3 — Mag-upload ng hanggang ${MAX_IMAGES} larawan sa isang mensahe**\n\n` +
                    `Target: ${targetMeta.emoji} ${targetLabel} (${targetMeta.label})\n` +
                    `Title: **${titlePreview}**\n\n` +
                    `📎 I-send ang **1 hanggang ${MAX_IMAGES} larawan** dito sa <#${sourceChannel.id}>.` +
                    sameChannelWarning +
                    `\n⏳ Maghihintay ako ng 5 minuto. (I-type ang \`cancel\` o i-click ang **Cancel** para ihinto.)`,
                components: [cancelRow]
            };

            let promptMessage;
            if (uploadPromptInteraction) {
                await uploadPromptInteraction.update(uploadPromptPayload);
                promptMessage = await modalInteraction.fetchReply();
            } else {
                promptMessage = await modalInteraction.editReply(uploadPromptPayload);
            }

            const maxFileSize = getMaxFileSize(interaction.guild);
            const imageResult = await collectImageMessage({
                sourceChannel,
                replyMessage: promptMessage,
                interactionId: interaction.id,
                userId: interaction.user.id,
                modalInteraction,
                maxFileSize
            });

            if (imageResult.status === 'cancelled') {
                const payload = {
                    content: '⏹️ Cancelled: Walang nai-post na showcase.',
                    components: []
                };
                if (imageResult.componentInteraction) {
                    await imageResult.componentInteraction.update(payload).catch(() => {});
                } else {
                    await modalInteraction.editReply(payload).catch(() => {});
                }
                return;
            }

            if (imageResult.status === 'timeout') {
                return modalInteraction.editReply({
                    content: '⏳ Timeout: Walang nai-upload na larawan sa loob ng 5 minuto.',
                    components: []
                }).catch(() => {});
            }

            const { message: userMsg, selectedImages, totalImageCount } = imageResult;

            await modalInteraction.editReply({
                content: `⏳ Dina-download at pino-post sa ${targetLabel}...`,
                components: []
            }).catch(() => {});

            // I-download ang mga images (walang bot auth header para sa signed CDN URLs)
            const downloadedImages = [];
            for (const att of selectedImages) {
                const response = await fetch(att.url);
                if (!response.ok) {
                    throw new Error(`Hindi ma-download ang image: ${att.name} (HTTP ${response.status})`);
                }
                const buffer = await response.arrayBuffer();
                downloadedImages.push({
                    attachment: Buffer.from(buffer),
                    name: att.name || `car-image-${downloadedImages.length + 1}.png`
                });
            }

            // I-delete ang mensahe ng user sa admin channel pagkatapos ma-download
            await userMsg.delete().catch(() => {});

            // --- STEP 4: I-post ang showcase sa napiling target channel ---
            const contentMessage = [title, description].filter(Boolean).join('\n\n');
            const messagePayload = {
                ...(contentMessage ? { content: contentMessage } : {}),
                files: downloadedImages
            };

            const extraNote = totalImageCount > MAX_IMAGES
                ? `\nℹ️ Note: Unang ${MAX_IMAGES} images lang ang nai-post (${totalImageCount} ang sinend mo).`
                : '';

            if (targetChannel.type === ChannelType.GuildForum) {
                const threadName = truncate(title || 'Showcase', 100);
                const thread = await targetChannel.threads.create({
                    name: threadName,
                    autoArchiveDuration: ThreadAutoArchiveDuration.OneWeek,
                    message: messagePayload
                });

                await modalInteraction.editReply({
                    content:
                        `✅ **Car showcase posted!**\n` +
                        `📌 Target: ${targetLabel}\n` +
                        `🔗 ${thread.url}\n` +
                        `📸 ${downloadedImages.length} image${downloadedImages.length === 1 ? '' : 's'} uploaded.` +
                        extraNote,
                    components: []
                });
            } else {
                const posted = await targetChannel.send(messagePayload);

                await modalInteraction.editReply({
                    content:
                        `✅ **Car showcase posted!**\n` +
                        `📌 Target: ${targetLabel}\n` +
                        `🔗 ${posted.url}\n` +
                        `📸 ${downloadedImages.length} image${downloadedImages.length === 1 ? '' : 's'} uploaded.` +
                        extraNote,
                    components: []
                });
            }
        } catch (error) {
            console.error('Showcase error:', error);

            let userMessage = `❌ Nagka-error: ${error?.message || 'Unknown error'}`;
            if (error?.code === 40005) {
                userMessage = '❌ Masyadong malaki ang kabuuang size ng images para sa server upload limit.';
            } else if (error?.code === 50013) {
                userMessage = '❌ Kulang ako ng permission para mag-post sa napiling channel.';
            } else if (error?.code === 50001) {
                userMessage = '❌ Wala akong access sa napiling channel.';
            }

            await modalInteraction.editReply({
                content: userMessage,
                components: []
            }).catch(() => {});
        } finally {
            activeShowcases.delete(sessionKey);
        }
    }
};
