import type {
  CustomPolicyRule,
  PolicyEvaluation,
  RiskLevel,
  ServerProfile,
} from '../shared/types.js';

/**
 * Patterns that are HARD-BLOCKED at the engine level regardless of server mode.
 * These commands are catastrophic or classic remote-code-execution/obfuscation vectors.
 */
const HARD_BLOCK_PATTERNS: Array<{ id: string; regex: RegExp; reason: string }> = [
  {
    id: 'HB_RM_ROOT',
    regex: /\brm\s+(?:-[a-zA-Z]*[rf][a-zA-Z]*\s+|--recursive\s+|--force\s+)*(?:\/(?:\s|$|\*)|\/\*|~\/\*|\$HOME\/\*)/i,
    reason: 'Cấm tuyệt đối lệnh xóa đệ quy thư mục gốc hoặc thư mục home (rm -rf /).',
  },
  {
    id: 'HB_MKFS',
    regex: /\bmkfs(?:\.[a-z0-9]+)?\b/i,
    reason: 'Cấm tuyệt đối lệnh định dạng phân vùng ổ đĩa (mkfs).',
  },
  {
    id: 'HB_DD_BLOCK_DEVICE',
    regex: /\bdd\b[^\n]*\bof=\/dev\/(?:sd|nvme|vd|hd|xvd|mmcblk)/i,
    reason: 'Cấm tuyệt đối lệnh ghi đè trực tiếp thiết bị khối (dd of=/dev/...).',
  },
  {
    id: 'HB_FORK_BOMB',
    regex: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
    reason: 'Phát hiện Fork Bomb gây treo toàn bộ máy chủ.',
  },
  {
    id: 'HB_PIPE_TO_SHELL',
    regex: /\b(?:curl|wget|fetch)\b[^\n]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|dash|ash|python3?|perl|ruby)\b/i,
    reason: 'Cấm tuyệt đối tải script từ mạng và nạp thẳng vào shell (curl/wget | sh).',
  },
  {
    id: 'HB_ENCODED_SHELL',
    regex: /\bbase64\s+(?:-d|--decode)\b[^\n]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|python3?)\b/i,
    reason: 'Cấm tuyệt đối giải mã base64 và thực thi trực tiếp vào shell (obfuscated execution).',
  },
  {
    id: 'HB_CHMOD_ROOT',
    regex: /\bchmod\s+(?:-R|--recursive)\s+(?:0?777|a\+rwx)\s+\/(?:\s|$)/i,
    reason: 'Cấm tuyệt đối đổi quyền 777 đệ quy từ thư mục gốc.',
  },
  {
    id: 'HB_OVERWRITE_DISK',
    regex: />\s*\/dev\/(?:sd|nvme|vd|hd|xvd)[a-z0-9]*/i,
    reason: 'Cấm tuyệt đối ghi trực tiếp vào thiết bị ổ đĩa (/dev/sd*, /dev/nvme*).',
  },
  {
    id: 'HB_SHRED_SYSTEM',
    regex: /\b(?:wipefs|shred)\b[^\n]*\/dev\//i,
    reason: 'Cấm tuyệt đối xóa dữ liệu thiết bị lưu trữ bằng wipefs/shred.',
  },
];

/**
 * High-risk keywords that ALWAYS escalate riskLevel to HIGH or CRITICAL
 * and require explicit human approval with prominent warning.
 */
const HIGH_RISK_PATTERNS: Array<{ id: string; regex: RegExp; risk: RiskLevel; reason: string }> = [
  {
    id: 'HR_SUDO_PRIV',
    regex: /\b(?:sudo|su|doas|pkexec)\b/,
    risk: 'HIGH',
    reason: 'Lệnh yêu cầu leo thang đặc quyền (sudo/su).',
  },
  {
    id: 'HR_DESTRUCTIVE_FS',
    regex: /\b(?:rm|rmdir|unlink|shred|truncate|mv)\b/,
    risk: 'HIGH',
    reason: 'Lệnh xóa, cắt ngắn hoặc di chuyển tệp/thư mục.',
  },
  {
    id: 'HR_SYSTEM_POWER',
    regex: /\b(?:shutdown|reboot|poweroff|halt|init\s+[06]|telinit)\b/,
    risk: 'CRITICAL',
    reason: 'Lệnh tắt hoặc khởi động lại máy chủ.',
  },
  {
    id: 'HR_SERVICE_CONTROL',
    regex: /\b(?:systemctl|service)\s+(?:stop|restart|reload|disable|mask|kill)\b/,
    risk: 'HIGH',
    reason: 'Lệnh dừng, khởi động lại hoặc vô hiệu hóa dịch vụ hệ thống.',
  },
  {
    id: 'HR_FIREWALL_NET',
    regex: /\b(?:iptables|ip6tables|nft|ufw|firewall-cmd|route|ip\s+(?:addr|link|route)\s+(?:add|del|set|flush))\b/,
    risk: 'CRITICAL',
    reason: 'Lệnh thay đổi tường lửa hoặc cấu hình mạng (nguy cơ mất kết nối SSH).',
  },
  {
    id: 'HR_USER_PERM',
    regex: /\b(?:useradd|userdel|usermod|passwd|groupmod|chown|chmod|visudo)\b/,
    risk: 'HIGH',
    reason: 'Lệnh thay đổi tài khoản người dùng, mật khẩu hoặc phân quyền.',
  },
  {
    id: 'HR_PACKAGE_MGR',
    regex: /\b(?:apt|apt-get|yum|dnf|pacman|apk|pip|pip3|npm|yarn|pnpm)\s+(?:install|remove|purge|upgrade|dist-upgrade|autoremove|uninstall)\b/,
    risk: 'MEDIUM',
    reason: 'Lệnh cài đặt, nâng cấp hoặc gỡ bỏ gói phần mềm.',
  },
  {
    id: 'HR_DOCKER_MUTATE',
    regex: /\bdocker(?:\s+compose)?\s+(?:rm|rmi|stop|kill|restart|down|prune|exec|run|up)\b/,
    risk: 'HIGH',
    reason: 'Lệnh thay đổi trạng thái container/volume Docker.',
  },
  {
    id: 'HR_K8S_MUTATE',
    regex: /\bkubectl\s+(?:delete|apply|patch|edit|replace|drain|cordon|scale|rollout)\b/,
    risk: 'CRITICAL',
    reason: 'Lệnh thay đổi tài nguyên cụm Kubernetes.',
  },
  {
    id: 'HR_INLINE_INTERPRETER',
    regex: /\b(?:python|python3|node|perl|ruby|php|bash|sh|zsh)\s+(?:-c|-e)\b/,
    risk: 'HIGH',
    reason: 'Thực thi mã nội tuyến qua trình thông dịch (khó kiểm soát tác động tĩnh).',
  },
  {
    id: 'HR_SENSITIVE_FILE_ACCESS',
    regex: /(?:\/etc\/shadow|\/etc\/sudoers|\/root\/\.ssh|\.ssh\/id_|\bid_rsa\b|\bid_ed25519\b|\.env\b)/,
    risk: 'HIGH',
    reason: 'Lệnh truy cập tệp bí mật, khóa SSH hoặc tệp cấu hình nhạy cảm (.env / shadow).',
  },
];

/**
 * Strict Read-Only Allowlist for STANDARD mode.
 * Commands MUST have NO shell chaining, NO redirects, NO subshells, and NO dangerous flags.
 */
const STRICT_READ_ONLY_COMMANDS = new Set([
  'ls',
  'll',
  'pwd',
  'whoami',
  'id',
  'hostname',
  'uname',
  'uptime',
  'date',
  'df',
  'du',
  'free',
  'ps',
  'top',
  'htop',
  'vmstat',
  'iostat',
  'lscpu',
  'lsblk',
  'lsusb',
  'lsof',
  'ss',
  'netstat',
  'ip',
  'ping',
  'dig',
  'nslookup',
  'cat',
  'head',
  'tail',
  'wc',
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'stat',
  'file',
  'which',
  'whereis',
  'env',
  'printenv',
  'dmesg',
  'journalctl',
  'systemctl',
  'docker',
  'git',
  'nginx',
  'find',
]);

/** Safe read-only pipe filters allowed in RELAXED mode */
const SAFE_PIPE_FILTERS = new Set(['grep', 'egrep', 'fgrep', 'head', 'tail', 'wc', 'sort', 'uniq', 'cut', 'tr', 'less']);

/**
 * Subcommand validators for multi-purpose tools in the allowlist
 * so that e.g. `docker ps` is read-only, while `docker rm` is NOT.
 */
function isSafeAllowlistedSubcommand(tokens: string[]): { safe: boolean; reason?: string } {
  const base = tokens[0];
  const sub = tokens[1] ?? '';

  if (base === 'systemctl') {
    const safeSubs = new Set(['status', 'is-active', 'is-enabled', 'list-units', 'list-unit-files', 'show', 'cat']);
    return safeSubs.has(sub)
      ? { safe: true }
      : { safe: false, reason: `systemctl ${sub} không thuộc nhóm chỉ đọc.` };
  }

  if (base === 'docker') {
    const safeSubs = new Set(['ps', 'images', 'logs', 'inspect', 'stats', 'version', 'info', 'network', 'volume']);
    if (!safeSubs.has(sub)) {
      return { safe: false, reason: `docker ${sub} không thuộc nhóm chỉ đọc.` };
    }
    if ((sub === 'network' || sub === 'volume') && !['ls', 'inspect'].includes(tokens[2] ?? '')) {
      return { safe: false, reason: `docker ${sub} ${tokens[2] ?? ''} có thể thay đổi cấu hình.` };
    }
    return { safe: true };
  }

  if (base === 'git') {
    const safeSubs = new Set(['status', 'log', 'diff', 'branch', 'show', 'rev-parse', 'describe']);
    if (!safeSubs.has(sub)) {
      return { safe: false, reason: `git ${sub} không thuộc nhóm chỉ đọc.` };
    }
    if (sub === 'branch' && tokens.some((t) => /^-(d|D|m|M|c|C)$/.test(t))) {
      return { safe: false, reason: 'git branch có cờ xóa/đổi tên nhánh.' };
    }
    return { safe: true };
  }

  if (base === 'ip') {
    const safeActions = new Set(['a', 'addr', 'address', 'r', 'route', 'l', 'link', 'n', 'neigh']);
    const hasMutate = tokens.some((t) => /^(add|del|delete|set|replace|change|flush)$/i.test(t));
    return safeActions.has(sub) && !hasMutate
      ? { safe: true }
      : { safe: false, reason: 'Lệnh ip có thao tác thay đổi mạng.' };
  }

  if (base === 'find') {
    const dangerousFindFlags = tokens.some((t) =>
      /^-(delete|exec|execdir|ok|okdir|fprint|fprintf|fls)$/.test(t),
    );
    return dangerousFindFlags
      ? { safe: false, reason: 'Lệnh find chứa cờ thực thi hoặc xóa (-delete/-exec).' }
      : { safe: true };
  }

  if (base === 'nginx') {
    return tokens.includes('-t') || tokens.includes('-T') || tokens.includes('-v') || tokens.includes('-V')
      ? { safe: true }
      : { safe: false, reason: 'Lệnh nginx không phải kiểm tra cấu hình (-t/-v).' };
  }

  if (base === 'top' || base === 'htop') {
    return base === 'top' && tokens.includes('-b') && tokens.includes('-n')
      ? { safe: true }
      : { safe: false, reason: 'top/htop tương tác cần chạy ở chế độ batch (-b -n 1) hoặc duyệt thủ công.' };
  }

  if (base === 'env' || base === 'printenv') {
    // Reading all env vars often leaks secrets — require approval!
    return { safe: false, reason: 'env/printenv có thể lộ biến môi trường nhạy cảm, cần duyệt trước.' };
  }

  return { safe: true };
}

/**
 * Detects shell chaining, command substitution, redirections, and newline injection.
 */
function detectShellOperators(command: string): { hasOperators: boolean; hasOnlySafePipes: boolean; details: string[] } {
  const details: string[] = [];

  if (/[\r\n]/.test(command)) details.push('Chứa ký tự xuống dòng (multi-line command)');
  if (/\$\(|`/.test(command)) details.push('Chứa Command Substitution ($(...) hoặc backtick)');
  if (/&&|\|\||;/.test(command)) details.push('Chứa toán tử ghép chuỗi lệnh (&&, ||, ;)');
  if (/(?:^|[^0-9])(?:>>|>|<|2>&1|&>)/.test(command)) details.push('Chứa toán tử chuyển hướng I/O (>, >>, <)');
  if (/(?:^|\s)&(?:\s|$)/.test(command)) details.push('Chứa toán tử chạy nền (&)');

  const hasPipe = /\|(?!\|)/.test(command);
  if (hasPipe) details.push('Chứa toán tử pipe (|)');

  return {
    hasOperators: details.length > 0,
    hasOnlySafePipes: hasPipe && details.length === 1,
    details,
  };
}

function tokenizeSimple(segment: string): string[] {
  const matches = segment.trim().match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g);
  return matches ? matches.map((m) => m.replace(/^['"]|['"]$/g, '')) : [];
}

/**
 * Default-Deny Command Policy Evaluator (Aegis Core).
 * Supports registering community CustomPolicyRule extensions.
 */
export class CommandPolicyEvaluator {
  private readonly customRules: CustomPolicyRule[] = [];

  registerCustomRule(rule: CustomPolicyRule): void {
    this.customRules.push(rule);
  }

  evaluate(rawCommand: string, server: ServerProfile): PolicyEvaluation {
    const command = rawCommand.trim();
    if (!command) {
      return {
        decision: 'HARD_BLOCK',
        riskLevel: 'HIGH',
        reasons: ['Lệnh rỗng không hợp lệ.'],
        matchedRuleId: 'HB_EMPTY',
        parsedBaseCommands: [],
        hasShellOperators: false,
      };
    }

    // 1. Check Hard-Block patterns FIRST (cannot be bypassed by any server mode or custom rule)
    for (const rule of HARD_BLOCK_PATTERNS) {
      if (rule.regex.test(command)) {
        return {
          decision: 'HARD_BLOCK',
          riskLevel: 'CRITICAL',
          reasons: [rule.reason],
          matchedRuleId: rule.id,
          parsedBaseCommands: tokenizeSimple(command).slice(0, 1),
          hasShellOperators: detectShellOperators(command).hasOperators,
        };
      }
    }

    // 2. Run community custom rules (if any)
    for (const custom of this.customRules) {
      const result = custom.evaluate(command, server);
      if (result) return result;
    }

    // 3. Check High-Risk patterns
    const riskReasons: string[] = [];
    let highestRisk: RiskLevel = 'LOW';
    const riskWeight: Record<RiskLevel, number> = { LOW: 1, MEDIUM: 2, HIGH: 3, CRITICAL: 4 };

    for (const hr of HIGH_RISK_PATTERNS) {
      if (hr.regex.test(command)) {
        riskReasons.push(hr.reason);
        if (riskWeight[hr.risk] > riskWeight[highestRisk]) {
          highestRisk = hr.risk;
        }
      }
    }

    const opCheck = detectShellOperators(command);
    if (opCheck.hasOperators) {
      riskReasons.push(...opCheck.details);
      if (riskWeight[highestRisk] < riskWeight.MEDIUM) {
        highestRisk = 'MEDIUM';
      }
    }

    const segments = command.split(/\|(?!\|)/).map((s) => s.trim()).filter(Boolean);
    const parsedBaseCommands = segments.map((seg) => tokenizeSimple(seg)[0] ?? '').filter(Boolean);

    // 4. PARANOID mode (default for prod): ALWAYS require explicit human approval
    if (server.securityMode === 'PARANOID') {
      return {
        decision: 'REQUIRE_APPROVAL',
        riskLevel: highestRisk === 'LOW' ? 'MEDIUM' : highestRisk,
        reasons: [
          `Máy chủ '${server.name}' đang ở chế độ PARANOID (${server.environment.toUpperCase()}): mọi lệnh đều phải duyệt trước.`,
          ...riskReasons,
        ],
        matchedRuleId: 'MODE_PARANOID_GATE',
        parsedBaseCommands,
        hasShellOperators: opCheck.hasOperators,
      };
    }

    // 5. If any high-risk pattern matched, ALWAYS require approval
    if (highestRisk === 'HIGH' || highestRisk === 'CRITICAL' || riskReasons.some((r) => !opCheck.details.includes(r))) {
      return {
        decision: 'REQUIRE_APPROVAL',
        riskLevel: highestRisk,
        reasons: riskReasons,
        matchedRuleId: 'HIGH_RISK_GATE',
        parsedBaseCommands,
        hasShellOperators: opCheck.hasOperators,
      };
    }

    // 6. Strict Read-Only Allowlist check (no operators at all in STANDARD mode)
    if (!opCheck.hasOperators) {
      const tokens = tokenizeSimple(command);
      const base = tokens[0] ?? '';
      if (STRICT_READ_ONLY_COMMANDS.has(base)) {
        const subCheck = isSafeAllowlistedSubcommand(tokens);
        if (subCheck.safe) {
          return {
            decision: 'AUTO_ALLOW',
            riskLevel: 'LOW',
            reasons: [`Lệnh đọc thuần túy '${base}' khớp Strict Allowlist.`],
            matchedRuleId: 'ALLOWLIST_STRICT_READ',
            parsedBaseCommands,
            hasShellOperators: false,
          };
        }
        return {
          decision: 'REQUIRE_APPROVAL',
          riskLevel: 'MEDIUM',
          reasons: [subCheck.reason ?? 'Lệnh không thuộc nhóm chỉ đọc an toàn.'],
          matchedRuleId: 'SUBCOMMAND_NOT_READONLY',
          parsedBaseCommands,
          hasShellOperators: false,
        };
      }
    } else if (server.securityMode === 'RELAXED' && opCheck.hasOnlySafePipes && segments.length >= 2) {
      const firstTokens = tokenizeSimple(segments[0]);
      const firstBase = firstTokens[0] ?? '';
      const firstSafe = STRICT_READ_ONLY_COMMANDS.has(firstBase) && isSafeAllowlistedSubcommand(firstTokens).safe;
      const tailSafe = segments.slice(1).every((seg) => SAFE_PIPE_FILTERS.has(tokenizeSimple(seg)[0] ?? ''));
      if (firstSafe && tailSafe) {
        return {
          decision: 'AUTO_ALLOW',
          riskLevel: 'LOW',
          reasons: ['Lệnh đọc kết hợp bộ lọc pipe an toàn trong chế độ RELAXED.'],
          matchedRuleId: 'ALLOWLIST_RELAXED_PIPE',
          parsedBaseCommands,
          hasShellOperators: true,
        };
      }
    }

    // 7. DEFAULT-DENY fallback: anything not explicitly allowlisted requires human approval
    return {
      decision: 'REQUIRE_APPROVAL',
      riskLevel: highestRisk === 'LOW' ? 'MEDIUM' : highestRisk,
      reasons:
        riskReasons.length > 0
          ? riskReasons
          : [`Chính sách Default-Deny: lệnh '${parsedBaseCommands[0] ?? command}' không nằm trong danh sách đọc an toàn.`],
      matchedRuleId: 'DEFAULT_DENY_APPROVAL',
      parsedBaseCommands,
      hasShellOperators: opCheck.hasOperators,
    };
  }
}
