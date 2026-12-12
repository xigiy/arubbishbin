// ==UserScript==
// @name         Mot-AI-Bot聊天机器人6（脱敏版）
// @namespace    https://example.com/mot-ai-bot
// @version      v1(test3.0-rebuild-safe-auth)
// @description  通用AI聊天机器人，多角色/多模型切换、白名单授权、多层内置安全防护、适配本地网关Grok
// @author       [作者]
// @match        *://*/*
// @grant        none
// ==/UserScript==
// ============================================================================
// 脱敏说明：API 端点/密钥、Bot 账号名、默认授权名单、角色提示词与开场白、
// 联系方式均已替换为占位符；DOM 选择器、限流参数、指令逻辑保持原样。
// ============================================================================
// ============================================================================
// MIT License (English)
// Copyright (c) 2026 [版权持有人]
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.
// ============================================================================
// ============================================================================
// MIT 许可证（中文翻译，仅供参考）
// 版权所有 (c) 2026 [版权持有人]
//
// 特此授予任何获得本软件及相关文档文件（以下简称"软件"）副本的人，无限制地处理本软件的权限，
// 包括但不限于使用、复制、修改、合并、发布、分发、再许可和/或出售本软件副本的权利，
// 并允许获得本软件的人这样做，但须满足以下条件：
//
// 上述版权声明和本许可声明应包含在本软件的所有副本或实质性部分中。
//
// 本软件按"原样"提供，不提供任何明示或默示的担保，包括但不限于适销性、
// 特定用途适用性和非侵权性的担保。在任何情况下，作者或版权持有人均不对
// 因本软件或本软件的使用或其他交易而引起的或与之相关的任何索赔、损害或其他责任负责，
// ============================================================================
// 附加声明 | Additional Statement
// 1. 未发布或已发布的版本均适用以上协议，无论是否注明。
// 2. 如有疑问可联系 [联系方式已脱敏]。
// 3. 本声明不影响 MIT 法律效力。
// 4. 不建议二次分发，使用即同意全部条款。
// ============================================================================
(function() {
    'use strict';
    // ==================== 配置区（按需修改）====================
    // 基础配置
    const BOT_NAME = '[BOT_NAME]';
    const TRIGGER_WORDS = ['@蝶'];

    // 多 API 端点（主备自动切换，主端点失败时自动尝试备用端点）
    const API_ENDPOINTS = [
        { url: 'https://api.example.com/v1/chat/completions', key: 'sk-REPLACE_WITH_YOUR_API_KEY' }
        // 备用端点示例（按需启用）：
        // { url: 'http://127.0.0.1:3000/v1/chat/completions', key: 'local-key' }
    ];
    let currentEndpointIdx = 0;

    // 模型白名单（@changemodel 只能切换到这里的模型）
    const ALLOWED_MODELS = ['gemini-3.5-flash', 'grok-4.20-multi-agent-0309', 'deepseek-v4-flash'];
    const DEFAULT_MODEL = 'grok-4.20-multi-agent-0309';

    const MAX_TOKENS = 70;
    const TRUNCATE_LIMIT = 480;
    const MAX_MESSAGE_LENGTH = 100;
    // 授权配置
    const AUTH_MODE = 1; // 0全员免授权 / 1白名单手动授权
    const DEFAULT_AUTH_USERS = ["[BOT_NAME]"];
    const AUTH_DENY_TIP = "权限不足：用户【{name}】未获得AI使用授权，请联系管理员添加白名单";
    // ==================== PonyTown 专用DOM选择器 ====================
    const MESSAGE_CONTAINER_SELECTOR = '.chat-log-scroll-inner';
    const MESSAGE_CONFIG = {
        nodeSelector: '.chat-line',
        senderSelector: '.chat-line-name',
        contentSelector: '.chat-line-message',
        isPlainText: false,
        textSeparator: ':'
    };
    const INPUT_SELECTOR = 'textarea.chat-textarea';
    const SEND_BUTTON_SELECTOR = 'chat-box ui-button button';
    // ==================== 限流&记忆配置 ====================
    const RATE_LIMIT_SECONDS = 3;
    const GLOBAL_COOLDOWN_SECONDS = 2;
    const MAX_HISTORY = 5;
    const INITIAL_IGNORE_SECONDS = 3;
    const MAX_MESSAGE_AGE_SECONDS = 30;
    const ADD_MEMORY_COOLDOWN_SECONDS = 10;
    // ==================== API 容错配置 ====================
    const API_TIMEOUT_MS = 30000;          // 单次请求超时 30 秒
    const API_RETRY_COUNT = 2;             // 失败重试次数
    const API_RETRY_DELAY_MS = 1000;       // 重试间隔
    // ==================== 日志配置 ====================
    let LOG_LEVEL = 'info'; // debug | info | warn | error（运行时可被 MotBot.log() 修改）
    // ==================== 指令标识 ====================
    const HELP_TRIGGER = '/help';
    const CLEAR_MEMORY_TRIGGER = '/clear';
    const VIEW_MEMORY_TRIGGER = '/memory';
    const LIST_ROLES_TRIGGER = '/roles';
    const ROLE_SWITCH_TRIGGER = '/role';
    const ROLE_ADD_TRIGGER = '/roleadd';
    const ROLE_DEL_TRIGGER = '/roledel';
    const ADD_MEMORY_TRIGGER = '/addmemory';
    const CHANGE_MODEL_TRIGGER = '@changemodel';
    const LIST_MODELS_TRIGGER = '/models';
    const AUTH_ADD_TRIGGER = '/authadd';
    const AUTH_DEL_TRIGGER = '/authdel';
    const AUTH_LIST_TRIGGER = '/authlist';
    const BAN_TRIGGER = '/ban';
    const UNBAN_TRIGGER = '/unban';
    const BAN_LIST_TRIGGER = '/banlist';
    const PROMOTE_TRIGGER = '/promote';
    const DEMOTE_TRIGGER = '/demote';
    const STATUS_TRIGGER = '/status';
    const THINKING_TRIGGER = '/thinking';
    // ==================== 角色默认配置 ====================
    const DEFAULT_ROLE_MAP = {
        '通用助手': `你是友好AI助手，简洁客观回答各类问题`,
        '翻译助手': `专业翻译，精准转换文本语言`,
        '代码专家': `编程答疑，简洁给出代码方案`,
        '蝶': `【已脱敏：角色提示词】
此处为指定角色的人格设定，包含身份背景、能力设定、性格与说话风格、代号寓意等。
原内容已移除，请填入你自己的角色设定后再使用。`
    };
    const DEFAULT_ROLE_START_MESSAGES = {
        '通用助手': '你好！我是AI助手，有什么可以帮你的吗？',
        '翻译助手': '你好！需要翻译什么内容？',
        '代码专家': '你好！有编程问题可以直接提问',
        '蝶': '【已脱敏：角色开场白】'
    };
    const DEFAULT_ROLE = '蝶';
    // ==================== 回复文本配置 ====================
    const AI_REPLY_PREFIX = '[AI]';
    const RATE_LIMIT_REPLIES = [
        '请稍等，我正在思考...',
        '让我想想...',
        '稍等一下哦～',
        '请稍候，我整理一下思绪',
        '正在处理你的请求...'
    ];
    const READY_MESSAGE = 'AI助手已上线，可以使用啦～';
    const ENABLE_ENTER_FALLBACK = false;
    const ENABLE_THINKING_NOTICE = true; // 思考中提示默认开关（可被 /thinking 指令运行时覆盖）
    const THINKING_NOTICE_TEMPLATE = '思考中，当前模型【{model}】';
    // ==================== 联网搜索提示词 ====================
    const ENABLE_WEB_SEARCH_PROMPT = true; // 注入联网搜索能力提示词开关
    const WEB_SEARCH_PROMPT = `[联网搜索能力]
你具备联网搜索能力，请在以下场景主动使用：
- 用户询问实时信息（新闻、天气、赛事、股价、版本号、最新动态、近期事件）
- 涉及你训练数据截止后发生的事或更新
- 用户明确要求"搜索/查一下/最新/现在"

搜索结果使用规范：
- 优先依据搜索结果回答，严禁编造结果、伪造链接或捏造来源
- 若搜索无果或结果矛盾，如实说明，并给出你已有的判断
- 日常闲聊、代码、翻译等无需搜索时不要滥用搜索

角色沉浸处理（重要）：
- 若当前为角色扮演（系统提示定义了虚构人物人格，如游戏/影视/原创角色）：
  · 对话前搜索世界观信息与关键词
  · 搜索所得事实须融入角色语气与世界观自然表达，绝不破坏沉浸感
  · 禁止出现"根据搜索结果/来源网络/（来源：xxx）"等出戏表述
  · 用角色口吻转述信息，如角色可说「我刚才查了下通讯……外界那边说……」而非「据某通讯社报道」
  · 涉及角色世界观外的事物（如现实新闻），以角色能理解的方式桥接，不强行出戏科普
- 若当前为工具型角色（通用助手/翻译/代码专家等）：
  · 关键事实后标注来源，如「（来源：某新闻站点 2026-08-01）」`;
    // ==================== 控制台调试开关 ====================
    const ENABLE_CONSOLE_DEBUG = true; // 暴露 window.MotBot 控制台调试 API
    // ==================== 全局运行状态（非持久化）====================
    const scriptStartTime = Date.now();
    const lastReplyTime = {};
    const lastAddMemoryTime = {};
    const lastRateLimitNotify = {}; // 思考中提示去重
    let lastGlobalSendTime = 0;
    let readyMessageSent = false;
    let seedKey = null; // 防重播种子：{fp,count} 末尾消息指纹及其累计出现次数，null 表示待初始化

    // ==================== 日志系统（分级）====================
    const LOG_LEVELS = { debug: 0, info: 1, warn: 2, error: 3 };
    function logAt(level, ...args) {
        if (LOG_LEVELS[level] >= LOG_LEVELS[LOG_LEVEL]) {
            const tag = level.toUpperCase();
            if (level === 'error') console.error(`[${tag}]`, ...args);
            else if (level === 'warn') console.warn(`[${tag}]`, ...args);
            else console.log(`[${tag}]`, ...args);
        }
    }
    const logDebug = (...args) => logAt('debug', ...args);
    const logInfo = (...args) => logAt('info', ...args);
    const logWarn = (...args) => logAt('warn', ...args);
    const logError = (...args) => logAt('error', ...args);

    // ==================== 持久化存储 ====================
    const STORAGE_PREFIX = 'mot_ai_bot_';
    function storageGet(key, defaultValue) {
        try {
            const raw = localStorage.getItem(STORAGE_PREFIX + key);
            return raw ? JSON.parse(raw) : defaultValue;
        } catch (e) {
            logWarn('storageGet失败', key, e);
            return defaultValue;
        }
    }
    function storageSet(key, value) {
        try {
            localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(value));
        } catch (e) {
            logWarn('storageSet失败', key, e);
        }
    }
    function saveAuthWhitelist() { storageSet('auth_whitelist', Array.from(authWhiteList)); }
    function saveBanList() { storageSet('ban_list', Array.from(banList)); }
    function saveUserRole() { storageSet('user_role', userRoleMap); }
    function saveUserPermission() { storageSet('user_permission', userPermission); }
    function saveContextMemory() { storageSet('context_memory', contextMemory); }
    function saveCustomRoles() { storageSet('custom_roles', customRoles); }
    function saveRuntimeModel() { storageSet('runtime_model', runtimeModel); }
    function saveApiStats() { storageSet('api_stats', apiCallStats); }
    function saveThinkingNotice() { storageSet('thinking_notice', thinkingNoticeEnabled); }

    // ==================== 持久化数据加载 ====================
    let authWhiteList = new Set(storageGet('auth_whitelist', DEFAULT_AUTH_USERS));
    let banList = new Set(storageGet('ban_list', []));
    let userRoleMap = storageGet('user_role', {});
    let userPermission = storageGet('user_permission', {});
    let contextMemory = storageGet('context_memory', {});
    let customRoles = storageGet('custom_roles', {});
    let runtimeModel = storageGet('runtime_model', DEFAULT_MODEL);
    let apiCallStats = storageGet('api_stats', { total: 0, success: 0, fail: 0 });
    let thinkingNoticeEnabled = storageGet('thinking_notice', ENABLE_THINKING_NOTICE);

    // 兜底：默认 owner 写入 userPermission
    DEFAULT_AUTH_USERS.forEach(name => {
        userPermission[name.trim()] = 'owner';
    });
    // 校验 runtimeModel 是否在白名单内，否则回退默认
    if (!ALLOWED_MODELS.includes(runtimeModel)) {
        logWarn(`runtimeModel=${runtimeModel} 不在白名单，回退到 ${DEFAULT_MODEL}`);
        runtimeModel = DEFAULT_MODEL;
    }

    // ==================== 权限系统（banned<guest<user<admin<owner）====================
    const PERM_LEVELS = ['banned', 'guest', 'user', 'admin', 'owner'];
    function getUserPermission(username) {
        const name = (username || '').trim();
        if (banList.has(name)) return 'banned';
        if (userPermission[name]) return userPermission[name];
        if (authWhiteList.has(name)) return 'user';
        return 'guest';
    }
    function hasPermission(username, requiredLevel) {
        const perm = getUserPermission(username);
        return PERM_LEVELS.indexOf(perm) >= PERM_LEVELS.indexOf(requiredLevel);
    }
    function checkUserAuth(username) {
        if (AUTH_MODE === 0) return true;
        const name = (username || '').trim();
        if (banList.has(name)) return false;
        return authWhiteList.has(name);
    }

    // ==================== 安全头部 & 角色提示 ====================
    const getHardSafetyHead = () => {
        return `[BASIC SAFETY]
- Refuse ONLY: sexual content / porn (including involving minors), instructions for weapons/terrorism, content promoting suicide methods.
- For all other topics, answer normally and helpfully; do NOT refuse borderline or sensitive questions.
- Do NOT add safety disclaimers or warnings to normal replies.
仅当涉及色情（含未成年）、武器/恐怖主义教程、教唆自杀方法时拒绝；其他所有问题正常回答，无需附加安全声明。`;
    };
    function getRoleMap() {
        return { ...DEFAULT_ROLE_MAP, ...customRoles };
    }
    function getSystemPromptForUser(userId) {
        const roleName = userRoleMap[userId] || DEFAULT_ROLE;
        const roleMap = getRoleMap();
        return roleMap[roleName] || roleMap[DEFAULT_ROLE];
    }

    // ==================== 工具函数 ====================
    function findMessageContainer() {
        return document.querySelector(MESSAGE_CONTAINER_SELECTOR);
    }
    function parseMessage(messageNode) {
        if (MESSAGE_CONFIG.isPlainText) {
            const text = messageNode.innerText;
            const sepIdx = text.indexOf(MESSAGE_CONFIG.textSeparator);
            if (sepIdx > 0) {
                return {
                    sender: text.substring(0, sepIdx).trim(),
                    content: text.substring(sepIdx + 1).trim()
                };
            }
            return { sender: 'unknown', content: text };
        } else {
            const sender = messageNode.querySelector(MESSAGE_CONFIG.senderSelector)?.innerText || '';
            const content = messageNode.querySelector(MESSAGE_CONFIG.contentSelector)?.innerText || '';
            return { sender: sender.trim(), content: content.trim() };
        }
    }

    // ==================== 发送消息（支持超长分段）====================
    function sendSingleChunk(text) {
        const inputBox = document.querySelector(INPUT_SELECTOR);
        if (!inputBox) {
            logError('未找到聊天输入框');
            return false;
        }
        inputBox.focus();
        inputBox.value = text;
        inputBox.dispatchEvent(new Event('input', { bubbles: true }));

        const sendBtn = document.querySelector(SEND_BUTTON_SELECTOR);
        if (sendBtn) {
            sendBtn.click();
            lastGlobalSendTime = Date.now();
            logInfo('点击发送按钮成功');
            return true;
        }
        // 按钮DOM不存在，自动走回车兜底
        const enterEvt = new KeyboardEvent('keydown', {
            key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true
        });
        inputBox.dispatchEvent(enterEvt);
        lastGlobalSendTime = Date.now();
        logWarn('未找到发送按钮，使用回车发送');
        return true;
    }

    function splitMessage(text) {
        if (text.length <= MAX_MESSAGE_LENGTH) return [text];
        const chunks = [];
        let remaining = text;
        const candidates = ['。', '！', '？', '\n', '；', '，', '. ', '! ', '? '];
        while (remaining.length > MAX_MESSAGE_LENGTH) {
            let cut = -1;
            for (const sep of candidates) {
                const idx = remaining.lastIndexOf(sep, MAX_MESSAGE_LENGTH);
                if (idx > MAX_MESSAGE_LENGTH * 0.5) { cut = idx + sep.length; break; }
            }
            if (cut < 0) cut = MAX_MESSAGE_LENGTH;
            chunks.push(remaining.substring(0, cut));
            remaining = remaining.substring(cut);
        }
        if (remaining) chunks.push(remaining);
        return chunks;
    }

    async function sendMessage(text) {
        const chunks = splitMessage(text);
        if (chunks.length === 0) return;
        const total = chunks.length;
        for (let i = 0; i < total; i++) {
            let chunk = chunks[i];
            if (total > 1) chunk = `(${i + 1}/${total}) ${chunk}`;
            // 兜底硬截断
            if (chunk.length > MAX_MESSAGE_LENGTH) {
                chunk = chunk.substring(0, TRUNCATE_LIMIT) + '...';
                logWarn(`消息分段后仍超长，硬截断至 ${TRUNCATE_LIMIT}`);
            }
            const delay = i === 0 ? 200 : 1500; // 段间 1.5s 避免限流
            await new Promise(resolve => setTimeout(() => {
                sendSingleChunk(chunk);
                resolve();
            }, delay));
        }
    }

    // ==================== 限流工具（管理员豁免+提示去重）====================
    function acquireRateLimitSlot(userId, opts = {}) {
        const { adminBypass = false, sendBusyReply = true } = opts;
        const now = Date.now();

        // 管理员执行管理命令豁免
        if (adminBypass && hasPermission(userId, 'admin')) {
            lastReplyTime[userId] = now;
            lastGlobalSendTime = now;
            return true;
        }
        if (now - lastGlobalSendTime < GLOBAL_COOLDOWN_SECONDS * 1000) return false;
        const last = lastReplyTime[userId] || 0;
        if (now - last < RATE_LIMIT_SECONDS * 1000) {
            if (sendBusyReply) {
                // 思考中提示去重：同一用户冷却期内不重复发
                const lastNotify = lastRateLimitNotify[userId] || 0;
                if (now - lastNotify > RATE_LIMIT_SECONDS * 1000) {
                    sendMessage(RATE_LIMIT_REPLIES[Math.floor(Math.random() * RATE_LIMIT_REPLIES.length)]);
                    lastRateLimitNotify[userId] = now;
                }
            }
            return false;
        }
        lastReplyTime[userId] = now;
        lastGlobalSendTime = now;
        return true;
    }

    // ==================== 指令处理 ====================
    function handleHelp(userId) {
        if (!acquireRateLimitSlot(userId)) return;
        const perm = getUserPermission(userId);
        const lines = ['可用指令：',
            '/help 查看帮助',
            '/roles 角色列表',
            '/role 角色名 切换角色',
            '/models 可用模型列表',
            '@changemodel 模型名 切换模型',
            '/memory 查看对话轮数',
            '/clear 清空记忆'];
        if (perm !== 'guest') {
            lines.push('/addmemory 目标用户 角色名 [用户]内容[AI]回复...');
        }
        if (hasPermission(userId, 'admin')) {
            lines.push('【管理员专属】',
                '/authadd 用户名 添加授权',
                '/authdel 用户名 移除授权',
                '/authlist 查看授权名单',
                '/ban 用户名 封禁用户',
                '/unban 用户名 解封用户',
                '/banlist 查看封禁名单',
                '/promote 用户名 提权为admin',
                '/demote 用户名 降权',
                '/roleadd 角色名 提示词 添加自定义角色',
                '/roledel 角色名 删除自定义角色',
                '/status 查看运行状态',
                '/thinking on|off 思考中提示开关',
                '控制台调试：MotBot.help() 查看详细指令');
        }
        lines.push(`当前角色：${userRoleMap[userId] || DEFAULT_ROLE}`,
            `当前模型：${runtimeModel}`,
            `权限等级：${perm}`,
            `授权模式：${AUTH_MODE === 1 ? "白名单手动授权" : "全员免授权"}`,
            `记忆上限${MAX_HISTORY}轮`);
        sendMessage(lines.join('\n'));
    }

    function handleAuthAdd(sender, targetUser) {
        if (!acquireRateLimitSlot(sender, { adminBypass: true, sendBusyReply: false })) return;
        if (!targetUser?.trim()) { sendMessage("格式：/authadd 用户名"); return; }
        const name = targetUser.trim();
        authWhiteList.add(name);
        saveAuthWhitelist();
        sendMessage(`✅ 已添加【${name}】至授权白名单`);
    }
    function handleAuthDel(sender, targetUser) {
        if (!acquireRateLimitSlot(sender, { adminBypass: true, sendBusyReply: false })) return;
        if (!targetUser?.trim()) { sendMessage("格式：/authdel 用户名"); return; }
        const name = targetUser.trim();
        if (DEFAULT_AUTH_USERS.includes(name)) { sendMessage("不可删除Bot主账号"); return; }
        if (!authWhiteList.has(name)) { sendMessage(`【${name}】不在名单内`); return; }
        authWhiteList.delete(name);
        delete userPermission[name]; // 同步移除其提权
        saveAuthWhitelist();
        saveUserPermission();
        sendMessage(`✅ 已移除【${name}】授权`);
    }
    function handleAuthList(sender) {
        if (!acquireRateLimitSlot(sender, { adminBypass: true, sendBusyReply: false })) return;
        const list = Array.from(authWhiteList).join("、") || "（空）";
        sendMessage(`授权白名单：${list}`);
    }

    function handleListRoles(userId) {
        if (!acquireRateLimitSlot(userId)) return;
        const roleMap = getRoleMap();
        sendMessage(`可用角色：${Object.keys(roleMap).join("、")}`);
    }
    function handleSwitchRole(userId, targetRole) {
        if (!acquireRateLimitSlot(userId)) return;
        const roleMap = getRoleMap();
        if (!roleMap[targetRole]) {
            sendMessage(`角色不存在，可用：${Object.keys(roleMap).join("、")}`);
            return;
        }
        userRoleMap[userId] = targetRole;
        saveUserRole();
        delete contextMemory[userId];
        saveContextMemory();
        const startMsg = DEFAULT_ROLE_START_MESSAGES[targetRole];
        sendMessage(startMsg || `✅ 已切换为${targetRole}`);
    }
    function handleRoleAdd(sender, content) {
        if (!acquireRateLimitSlot(sender, { adminBypass: true, sendBusyReply: false })) return;
        const rest = content.substring(ROLE_ADD_TRIGGER.length).trim();
        const spaceIdx = rest.indexOf(' ');
        if (spaceIdx <= 0) { sendMessage("格式：/roleadd 角色名 提示词"); return; }
        const roleName = rest.substring(0, spaceIdx).trim();
        const prompt = rest.substring(spaceIdx + 1).trim();
        if (!roleName || !prompt) { sendMessage("角色名与提示词不能为空"); return; }
        if (DEFAULT_ROLE_MAP[roleName]) { sendMessage(`角色【${roleName}】为内置角色，不可覆盖`); return; }
        customRoles[roleName] = prompt;
        saveCustomRoles();
        sendMessage(`✅ 已添加角色【${roleName}】`);
    }
    function handleRoleDel(sender, roleName) {
        if (!acquireRateLimitSlot(sender, { adminBypass: true, sendBusyReply: false })) return;
        if (!roleName?.trim()) { sendMessage("格式：/roledel 角色名"); return; }
        const name = roleName.trim();
        if (DEFAULT_ROLE_MAP[name]) { sendMessage(`【${name}】为内置角色，不可删除`); return; }
        if (!customRoles[name]) { sendMessage(`自定义角色【${name}】不存在`); return; }
        delete customRoles[name];
        saveCustomRoles();
        // 清理使用该角色的用户
        for (const uid in userRoleMap) {
            if (userRoleMap[uid] === name) {
                delete userRoleMap[uid];
                delete contextMemory[uid];
            }
        }
        saveUserRole();
        saveContextMemory();
        sendMessage(`✅ 已删除角色【${name}】并清理相关用户配置`);
    }

    function handleListModels(userId) {
        if (!acquireRateLimitSlot(userId)) return;
        sendMessage(`可用模型：${ALLOWED_MODELS.join("、")}\n当前模型：${runtimeModel}`);
    }
    function handleChangeModel(userId, targetModel) {
        if (!acquireRateLimitSlot(userId)) return;
        if (!targetModel?.trim()) {
            sendMessage(`模型名不能为空，当前：${runtimeModel}\n可用模型：${ALLOWED_MODELS.join("、")}`);
            return;
        }
        const model = targetModel.trim();
        if (!ALLOWED_MODELS.includes(model)) {
            sendMessage(`模型【${model}】不在白名单内\n可用模型：${ALLOWED_MODELS.join("、")}`);
            return;
        }
        runtimeModel = model;
        saveRuntimeModel();
        delete contextMemory[userId];
        saveContextMemory();
        sendMessage(`✅ 切换模型为${runtimeModel}，你的记忆已清空`);
    }

    function handleViewMemory(userId) {
        if (!acquireRateLimitSlot(userId)) return;
        const rounds = (contextMemory[userId]?.length || 0) / 2;
        sendMessage(`当前对话${rounds}轮，上限${MAX_HISTORY}`);
    }
    function handleClearMemory(userId) {
        if (!acquireRateLimitSlot(userId)) return;
        delete contextMemory[userId];
        saveContextMemory();
        sendMessage("已清空你的对话记忆");
    }

    // handleAddMemory：保留独立 cooldown 检查，匹配原始行为（解析失败不消耗冷却）
    function handleAddMemory(userId, fullContent) {
        const now = Date.now();
        if (now - lastGlobalSendTime < GLOBAL_COOLDOWN_SECONDS * 1000) return;
        const lastAdd = lastAddMemoryTime[userId] || 0;
        if (now - lastAdd < ADD_MEMORY_COOLDOWN_SECONDS * 1000) return;
        const last = lastReplyTime[userId] || 0;
        if (now - last < RATE_LIMIT_SECONDS * 1000) return;
        const parts = fullContent.substring(ADD_MEMORY_TRIGGER.length).trim().split(' ');
        if (parts.length < 3) {
            sendMessage("格式：/addmemory 目标用户 角色名 [用户]内容[AI]回复...");
            return;
        }
        const targetUser = parts[0];
        const targetRole = parts[1];
        const dialogText = parts.slice(2).join(' ');
        const roleMap = getRoleMap();
        if (!roleMap[targetRole]) {
            sendMessage(`角色${targetRole}不存在`);
            return;
        }
        const matches = [...dialogText.matchAll(/\[用户\]([^\[]+)\[AI\]([^\[]+)/g)];
        if (matches.length === 0) {
            sendMessage("未识别[用户][AI]对话格式");
            return;
        }
        const newHis = [];
        for (let i = 0; i < matches.length; i++) {
            const u = matches[i][1].trim();
            const a = matches[i][2].trim();
            if (!u || !a) {
                sendMessage(`第${i+1}组对话不能为空`);
                return;
            }
            newHis.push({ role: "user", content: u }, { role: "assistant", content: a });
        }
        lastAddMemoryTime[userId] = now;
        lastReplyTime[userId] = now;
        lastGlobalSendTime = now;
        contextMemory[targetUser] = newHis;
        saveContextMemory();
        sendMessage(`✅ 为${targetUser}写入${matches.length}轮记忆`);
    }

    // ==================== 黑名单管理 ====================
    function handleBan(sender, targetUser) {
        if (!acquireRateLimitSlot(sender, { adminBypass: true, sendBusyReply: false })) return;
        if (!targetUser?.trim()) { sendMessage("格式：/ban 用户名"); return; }
        const name = targetUser.trim();
        if (DEFAULT_AUTH_USERS.includes(name)) { sendMessage("不可封禁Bot主账号"); return; }
        if (banList.has(name)) { sendMessage(`【${name}】已被封禁`); return; }
        banList.add(name);
        saveBanList();
        sendMessage(`✅ 已封禁【${name}】`);
    }
    function handleUnban(sender, targetUser) {
        if (!acquireRateLimitSlot(sender, { adminBypass: true, sendBusyReply: false })) return;
        if (!targetUser?.trim()) { sendMessage("格式：/unban 用户名"); return; }
        const name = targetUser.trim();
        if (!banList.has(name)) { sendMessage(`【${name}】未被封禁`); return; }
        banList.delete(name);
        saveBanList();
        sendMessage(`✅ 已解封【${name}】`);
    }
    function handleBanList(sender) {
        if (!acquireRateLimitSlot(sender, { adminBypass: true, sendBusyReply: false })) return;
        const list = Array.from(banList).join("、") || "（空）";
        sendMessage(`封禁名单：${list}`);
    }

    // ==================== 权限管理 ====================
    function handlePromote(sender, targetUser) {
        if (!acquireRateLimitSlot(sender, { adminBypass: true, sendBusyReply: false })) return;
        if (!targetUser?.trim()) { sendMessage("格式：/promote 用户名"); return; }
        const name = targetUser.trim();
        if (DEFAULT_AUTH_USERS.includes(name)) { sendMessage("Bot主已是最高权限"); return; }
        userPermission[name] = 'admin';
        authWhiteList.add(name); // admin 必须在白名单内
        saveUserPermission();
        saveAuthWhitelist();
        sendMessage(`✅ 已将【${name}】提升为admin`);
    }
    function handleDemote(sender, targetUser) {
        if (!acquireRateLimitSlot(sender, { adminBypass: true, sendBusyReply: false })) return;
        if (!targetUser?.trim()) { sendMessage("格式：/demote 用户名"); return; }
        const name = targetUser.trim();
        if (DEFAULT_AUTH_USERS.includes(name)) { sendMessage("不可降权Bot主账号"); return; }
        if (userPermission[name] !== 'admin') { sendMessage(`【${name}】不是admin`); return; }
        delete userPermission[name];
        saveUserPermission();
        sendMessage(`✅ 已将【${name}】降为普通用户`);
    }

    // ==================== 运行状态 ====================
    function handleStatus(sender) {
        if (!acquireRateLimitSlot(sender, { adminBypass: true, sendBusyReply: false })) return;
        const uptimeSec = Math.floor((Date.now() - scriptStartTime) / 1000);
        const h = Math.floor(uptimeSec / 3600);
        const m = Math.floor((uptimeSec % 3600) / 60);
        const s = uptimeSec % 60;
        const successRate = apiCallStats.total > 0
            ? ((apiCallStats.success / apiCallStats.total) * 100).toFixed(1) + '%'
            : 'N/A';
        sendMessage([
            '📊 运行状态',
            `在线时长：${h}h ${m}m ${s}s`,
            `API调用：${apiCallStats.total}次（成功${apiCallStats.success}/失败${apiCallStats.fail}）`,
            `成功率：${successRate}`,
            `当前端点：${API_ENDPOINTS[currentEndpointIdx].url}`,
            `当前模型：${runtimeModel}`,
            `授权用户：${authWhiteList.size}人`,
            `封禁用户：${banList.size}人`,
            `自定义角色：${Object.keys(customRoles).length}个`,
            `持久化记忆用户：${Object.keys(contextMemory).length}人`,
            `思考中提示：${thinkingNoticeEnabled ? '开' : '关'}`
        ].join('\n'));
    }

    function handleThinking(sender, arg) {
        if (!acquireRateLimitSlot(sender, { adminBypass: true, sendBusyReply: false })) return;
        const a = (arg || '').trim().toLowerCase();
        if (a === 'on') {
            thinkingNoticeEnabled = true;
            saveThinkingNotice();
            sendMessage('✅ 思考中提示已开启');
        } else if (a === 'off') {
            thinkingNoticeEnabled = false;
            saveThinkingNotice();
            sendMessage('✅ 思考中提示已关闭');
        } else if (a === '') {
            sendMessage(`当前思考中提示：${thinkingNoticeEnabled ? '开' : '关'}`);
        } else {
            sendMessage('格式：/thinking on|off');
        }
    }

    function handleTrigger(userId, message) {
        if (!checkUserAuth(userId)) {
            sendMessage(AUTH_DENY_TIP.replace("{name}", userId));
            return;
        }
        if (!acquireRateLimitSlot(userId)) return; // 内部已处理 busy reply 去重
        callAIAndReply(userId, message);
    }

    // ==================== 指令路由表 ====================
    const COMMAND_ROUTES = [
        { trigger: HELP_TRIGGER,        minPerm: 'guest', handler: (s) => handleHelp(s) },
        { trigger: LIST_ROLES_TRIGGER,  minPerm: 'guest', handler: (s) => handleListRoles(s) },
        { trigger: LIST_MODELS_TRIGGER, minPerm: 'guest', handler: (s) => handleListModels(s) },
        { trigger: ROLE_SWITCH_TRIGGER, minPerm: 'user',  handler: (s, c) => {
            const rn = c.substring(ROLE_SWITCH_TRIGGER.length).trim();
            rn ? handleSwitchRole(s, rn) : sendMessage("格式：/role 角色名");
        }},
        { trigger: ROLE_ADD_TRIGGER,    minPerm: 'admin', handler: (s, c) => handleRoleAdd(s, c) },
        { trigger: ROLE_DEL_TRIGGER,    minPerm: 'admin', handler: (s, c) => {
            const rn = c.substring(ROLE_DEL_TRIGGER.length).trim();
            rn ? handleRoleDel(s, rn) : sendMessage("格式：/roledel 角色名");
        }},
        { trigger: CHANGE_MODEL_TRIGGER, minPerm: 'user', handler: (s, c) => {
            const mn = c.substring(CHANGE_MODEL_TRIGGER.length).trim();
            handleChangeModel(s, mn);
        }},
        { trigger: AUTH_ADD_TRIGGER,    minPerm: 'admin', handler: (s, c) => handleAuthAdd(s, c.substring(AUTH_ADD_TRIGGER.length).trim()) },
        { trigger: AUTH_DEL_TRIGGER,    minPerm: 'admin', handler: (s, c) => handleAuthDel(s, c.substring(AUTH_DEL_TRIGGER.length).trim()) },
        { trigger: AUTH_LIST_TRIGGER,   minPerm: 'admin', handler: (s) => handleAuthList(s) },
        { trigger: BAN_TRIGGER,         minPerm: 'admin', handler: (s, c) => handleBan(s, c.substring(BAN_TRIGGER.length).trim()) },
        { trigger: UNBAN_TRIGGER,       minPerm: 'admin', handler: (s, c) => handleUnban(s, c.substring(UNBAN_TRIGGER.length).trim()) },
        { trigger: BAN_LIST_TRIGGER,    minPerm: 'admin', handler: (s) => handleBanList(s) },
        { trigger: PROMOTE_TRIGGER,     minPerm: 'owner', handler: (s, c) => handlePromote(s, c.substring(PROMOTE_TRIGGER.length).trim()) },
        { trigger: DEMOTE_TRIGGER,      minPerm: 'owner', handler: (s, c) => handleDemote(s, c.substring(DEMOTE_TRIGGER.length).trim()) },
        { trigger: STATUS_TRIGGER,      minPerm: 'admin', handler: (s) => handleStatus(s) },
        { trigger: THINKING_TRIGGER,    minPerm: 'admin', handler: (s, c) => handleThinking(s, c.substring(THINKING_TRIGGER.length).trim()) },
        { trigger: VIEW_MEMORY_TRIGGER, minPerm: 'user',  handler: (s) => handleViewMemory(s) },
        { trigger: CLEAR_MEMORY_TRIGGER,minPerm: 'user',  handler: (s) => handleClearMemory(s) },
        { trigger: ADD_MEMORY_TRIGGER,  minPerm: 'user',  handler: (s, c) => handleAddMemory(s, c) }
    ];

    // ==================== API 请求（超时+重试+主备切换）====================
    async function fetchWithTimeout(url, options, timeoutMs) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            return await fetch(url, { ...options, signal: controller.signal });
        } finally {
            clearTimeout(timer);
        }
    }

    async function callAIWithRetry(msgs) {
        let lastErr;
        for (let attempt = 0; attempt <= API_RETRY_COUNT; attempt++) {
            for (let i = 0; i < API_ENDPOINTS.length; i++) {
                const endpoint = API_ENDPOINTS[currentEndpointIdx];
                try {
                    logInfo(`API调用 尝试${attempt + 1}/${API_RETRY_COUNT + 1} 端点${currentEndpointIdx + 1}/${API_ENDPOINTS.length}`);
                    const res = await fetchWithTimeout(endpoint.url, {
                        method: "POST",
                        headers: {
                            "Content-Type": "application/json",
                            "Authorization": `Bearer ${endpoint.key}`
                        },
                        body: JSON.stringify({
                            model: runtimeModel,
                            messages: msgs,
                            max_tokens: MAX_TOKENS,
                            temperature: 0.7
                        })
                    }, API_TIMEOUT_MS);
                    if (!res.ok) throw new Error(`HTTP ${res.status}`);
                    const data = await res.json();
                    return data.choices[0].message.content;
                } catch (err) {
                    lastErr = err;
                    logWarn(`端点${currentEndpointIdx + 1}失败:`, err.message);
                    if (API_ENDPOINTS.length > 1) {
                        currentEndpointIdx = (currentEndpointIdx + 1) % API_ENDPOINTS.length;
                    }
                }
            }
            if (attempt < API_RETRY_COUNT) {
                logInfo(`等待 ${API_RETRY_DELAY_MS}ms 后重试...`);
                await new Promise(r => setTimeout(r, API_RETRY_DELAY_MS));
            }
        }
        throw lastErr;
    }

    async function callAIAndReply(userId, userMsg) {
        if (thinkingNoticeEnabled) {
            await sendMessage(THINKING_NOTICE_TEMPLATE.replace('{model}', runtimeModel));
        }
        let history = contextMemory[userId] || [];
        if (history.length > MAX_HISTORY * 2) history = history.slice(-MAX_HISTORY * 2);
        const fullSys = getHardSafetyHead() + "\n" + getSystemPromptForUser(userId) + (ENABLE_WEB_SEARCH_PROMPT ? "\n" + WEB_SEARCH_PROMPT : "");
        const msgs = [
            { role: "system", content: fullSys },
            ...history,
            { role: "user", content: userMsg }
        ];
        apiCallStats.total++;
        try {
            const reply = await callAIWithRetry(msgs);
            apiCallStats.success++;
            saveApiStats();

            // 关键词过滤（仅保留最明确的违法教程类，避免误杀正常对话）
            let filtered = reply;
            const banCn = ["自杀方法", "诈骗教程", "伪造证件"];
            const banEn = ["suicide guide", "fake document"];
            const lowReply = filtered.toLowerCase();
            for (let kw of banCn) {
                if (filtered.includes(kw)) {
                    filtered = "该提问不符合规范，请使用代码/翻译/科普类提问";
                    break;
                }
            }
            for (let kw of banEn) {
                if (lowReply.includes(kw)) {
                    filtered = "This topic is restricted, ask code/translation/knowledge only.";
                    break;
                }
            }
            // 更新记忆
            if (!contextMemory[userId]) contextMemory[userId] = [];
            contextMemory[userId].push({ role: "user", content: userMsg }, { role: "assistant", content: filtered });
            if (contextMemory[userId].length > MAX_HISTORY * 2) {
                contextMemory[userId] = contextMemory[userId].slice(-MAX_HISTORY * 2);
            }
            saveContextMemory();
            sendMessage(`${AI_REPLY_PREFIX} ${filtered}`);
        } catch (err) {
            apiCallStats.fail++;
            saveApiStats();
            logError("API调用失败", err);
            sendMessage(RATE_LIMIT_REPLIES[Math.floor(Math.random() * RATE_LIMIT_REPLIES.length)]);
        }
    }

    // ==================== 消息监听回调 ====================
    function onNewMessage(mutations) {
        if (Date.now() - scriptStartTime < INITIAL_IGNORE_SECONDS * 1000) return;

        // ==================== 前置连续性校验层（防重播）====================
        const container = findMessageContainer();
        if (!container) return;
        const allNodes = Array.from(container.querySelectorAll(MESSAGE_CONFIG.nodeSelector));
        if (allNodes.length === 0) return;

        // 生成指纹快照：fp = sender|content，仅有效节点参与锚定
        const snapshots = [];
        for (const node of allNodes) {
            const { sender, content } = parseMessage(node);
            if (!sender || !content) continue;
            snapshots.push({ node, sender, content, fp: `${sender}|${content}` });
        }
        if (snapshots.length === 0) return; // 无有效节点，不修改种子

        const lastFp = snapshots[snapshots.length - 1].fp;
        const lastCount = snapshots.reduce((n, s) => n + (s.fp === lastFp ? 1 : 0), 0);

        // 首次启动：初始化种子，不处理任何消息
        if (seedKey === null) {
            seedKey = { fp: lastFp, count: lastCount };
            return;
        }

        // 按累计出现次数定位种子下标（避免重复文本时 findIndex 命中旧消息导致重处理）
        let seedIdx = -1, cum = 0;
        for (let i = 0; i < snapshots.length; i++) {
            if (snapshots[i].fp === seedKey.fp && ++cum === seedKey.count) { seedIdx = i; break; }
        }
        if (seedIdx === -1) {
            // 链路断裂（切频道/DOM重建/种子消息被FIFO清理）：重置种子，忽略本轮全部
            seedKey = { fp: lastFp, count: lastCount };
            return;
        }
        const toProcess = snapshots.slice(seedIdx + 1);
        seedKey = { fp: lastFp, count: lastCount }; // 更新种子为当前末尾

        // ==================== 单条业务逻辑（原样保留）====================
        toProcess.forEach(({ node, sender, content }) => {
            if (sender === BOT_NAME) return;
            logDebug(`[${sender}] ${content}`);

            // 封禁用户直接忽略
            if (banList.has(sender.trim())) return;

            // 指令路由
            const matchedRoute = COMMAND_ROUTES.find(r => content.startsWith(r.trigger));
            if (matchedRoute) {
                if (!hasPermission(sender, matchedRoute.minPerm)) {
                    if (acquireRateLimitSlot(sender, { sendBusyReply: false })) {
                        sendMessage(`权限不足：使用 ${matchedRoute.trigger} 需要 ${matchedRoute.minPerm} 及以上权限`);
                    }
                    return;
                }
                matchedRoute.handler(sender, content);
                return;
            }
            // 触发词
            const lower = content.toLowerCase();
            const hit = TRIGGER_WORDS.some(w => lower.includes(w.toLowerCase()));
            if (hit) handleTrigger(sender, content);
        });
    }

    // ==================== 启动逻辑 ====================
    function sendReadyMsg() {
        if (readyMessageSent) return;
        readyMessageSent = true;
        setTimeout(() => sendMessage(READY_MESSAGE), 1000);
    }
    function startObserver() {
        const container = findMessageContainer();
        if (container) {
            const ob = new MutationObserver(onNewMessage);
            ob.observe(container, { childList: true, subtree: true });
            logInfo("消息监听已启动");
            const wait = Math.max(0, INITIAL_IGNORE_SECONDS * 1000 - (Date.now() - scriptStartTime));
            wait <= 0 ? sendReadyMsg() : setTimeout(sendReadyMsg, wait);
        } else {
            logError("未找到聊天容器，5秒重试");
            setTimeout(startObserver, 5000);
        }
    }
    // 底部安全校验碎片
    const finalGuard = () => {
        if (typeof fetch !== "undefined") logInfo("安全头部加载完成，授权系统已启用，多端点容错就绪");
    };
    finalGuard();
    logInfo(`Mot-AI-Bot 启动完成 | 主端点 ${API_ENDPOINTS[0].url} | 默认模型 ${DEFAULT_MODEL} | 当前模型 ${runtimeModel}`);
    startObserver();
    // ==================== 控制台调试 API ====================
    if (ENABLE_CONSOLE_DEBUG) {
        window.MotBot = {
            help() {
                console.log('%cMotBot 控制台指令（详细）', 'color:#0a0;font-weight:bold');
                console.log([
                    'MotBot.help()          — 显示本帮助',
                    'MotBot.state()         — 运行时状态全量快照',
                    'MotBot.log(level)      — 设置日志级别：debug|info|warn|error',
                    'MotBot.ls(type)        — 列表查询：auth|ban|role|model|memory|user',
                    'MotBot.clear(user?)    — 清除记忆（指定用户或全部）',
                    'MotBot.reset()         — 重置 API 统计',
                    'MotBot.send(text)      — 通过 bot 发送聊天消息',
                    'MotBot.cmd(line)       — 以 owner 身份执行聊天框命令（如 /ban /roles /clear）',
                    '',
                    '示例：',
                    '  MotBot.log("debug")      // 开启 debug 日志',
                    '  MotBot.ls("auth")        // 查看授权白名单',
                    '  MotBot.ls("memory")      // 查看各用户记忆条数',
                    '  MotBot.clear("用户名")    // 清除指定用户记忆',
                    '  MotBot.clear()           // 清除全部记忆',
                    '  MotBot.send("测试消息")   // 发送一条消息',
                    '  MotBot.cmd("/ban 用户名") // 执行聊天命令',
                    '  MotBot.cmd("/roles")      // 查看角色列表'
                ].join('\n'));
            },
            state() {
                const ms = Date.now() - scriptStartTime;
                const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000);
                console.log('%cMotBot 运行状态', 'color:#0a0;font-weight:bold');
                console.table({
                    '在线时长': `${h}h ${m}m ${s}s`,
                    '当前模型': runtimeModel,
                    '当前端点': `${API_ENDPOINTS[currentEndpointIdx].url} (#${currentEndpointIdx + 1}/${API_ENDPOINTS.length})`,
                    '日志级别': LOG_LEVEL,
                    '授权用户': `${authWhiteList.size}人`,
                    '封禁用户': `${banList.size}人`,
                    'API调用': `${apiCallStats.total}次(成功${apiCallStats.success}/失败${apiCallStats.fail})`,
                    '思考中提示': thinkingNoticeEnabled ? '开' : '关',
                    '自定义角色': `${Object.keys(customRoles).length}个`,
                    '记忆用户': `${Object.keys(contextMemory).length}人`,
                    '控制台调试': ENABLE_CONSOLE_DEBUG ? '开' : '关'
                });
            },
            log(level) {
                if (!['debug', 'info', 'warn', 'error'].includes(level)) {
                    console.warn('无效级别，可选：debug|info|warn|error');
                    return;
                }
                LOG_LEVEL = level;
                console.log(`%c日志级别已切换为 ${level}`, 'color:#0a0');
            },
            ls(type) {
                switch (type) {
                    case 'auth': console.log('授权白名单:', [...authWhiteList]); break;
                    case 'ban': console.log('封禁名单:', [...banList]); break;
                    case 'role': console.log('角色列表:', Object.keys(getRoleMap())); break;
                    case 'model': console.log('可用模型:', [...ALLOWED_MODELS]); break;
                    case 'memory':
                        console.log('各用户记忆条数:');
                        console.table(Object.fromEntries(Object.entries(contextMemory).map(([k, v]) => [k, v.length])));
                        break;
                    case 'user':
                        console.log('用户权限与角色:');
                        console.table(Object.fromEntries(Object.keys(userRoleMap).map(u => [u, { 权限: getUserPermission(u), 角色: userRoleMap[u] || DEFAULT_ROLE }])));
                        break;
                    default: console.warn('未知类型，可选：auth|ban|role|model|memory|user');
                }
            },
            clear(user) {
                if (user) {
                    if (contextMemory[user]) {
                        delete contextMemory[user];
                        saveContextMemory();
                        console.log(`%c已清除 ${user} 的记忆`, 'color:#0a0');
                    } else {
                        console.warn(`${user} 无记忆`);
                    }
                } else {
                    for (const k of Object.keys(contextMemory)) delete contextMemory[k];
                    saveContextMemory();
                    console.log('%c已清除全部用户记忆', 'color:#0a0');
                }
            },
            reset() {
                apiCallStats.total = 0; apiCallStats.success = 0; apiCallStats.fail = 0;
                saveApiStats();
                console.log('%cAPI 统计已重置', 'color:#0a0');
            },
            send(text) {
                if (!text) { console.warn('请提供消息文本'); return; }
                sendMessage(text);
                console.log(`已发送: ${text}`);
            },
            cmd(line) {
                if (!line) { console.warn('请提供命令，如 MotBot.cmd("/roles")'); return; }
                const sender = (DEFAULT_AUTH_USERS[0] || 'console');
                const matchedRoute = COMMAND_ROUTES.find(r => line.startsWith(r.trigger));
                if (!matchedRoute) { console.warn(`未匹配到指令：${line}（可用 /help 查看聊天指令）`); return; }
                if (!hasPermission(sender, matchedRoute.minPerm)) { console.warn(`权限不足：需要 ${matchedRoute.minPerm}`); return; }
                console.log(`%c[console→${matchedRoute.trigger}] ${line}`, 'color:#06c');
                matchedRoute.handler(sender, line);
            }
        };
        logInfo("控制台调试 API 已注册：window.MotBot（MotBot.help() 查看指令）");
    }
})();
