import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';

// This entry point runs in Node.js only. Never ship credentials to a browser.
try {
  loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url)));
} catch (error) {
  if (error.code !== 'ENOENT') {
    console.error('无法读取本地 .env 文件，请检查文件权限和格式。');
    process.exit(1);
  }
}

const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
const model = process.env.ANTHROPIC_MODEL?.trim();
const redact = (text) => apiKey ? String(text).split(apiKey).join('[已隐藏密钥]') : String(text);

if (!apiKey || !model) {
  console.error('尚未配置：请在项目根目录 .env 中填写 ANTHROPIC_API_KEY 和 ANTHROPIC_MODEL，保存后重试。不要将 Key 发进聊天。');
  process.exit(1);
}

try {
  console.log('正在发送：你好，Claude。');
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    redirect: 'error',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: 256,
      messages: [{ role: 'user', content: '你好，Claude。' }],
    }),
    signal: AbortSignal.timeout(45_000),
  });

  if (!response.ok) {
    const hints = {
      400: '请求或账户计费状态需要检查。',
      401: 'Key 无效或已撤销，请在本地检查。',
      403: '账户没有此操作的权限。',
      404: '请核实配置的模型是否可用于当前账户。',
      429: '请求受到额度或频率限制，请稍后重试。',
      529: '服务暂时繁忙，请稍后重试。',
    };
    // Do not print raw error bodies, request headers, or credentials.
    console.error(`调用失败（HTTP ${response.status}）。${hints[response.status] ?? '上游服务异常，请稍后重试。'}`);
    process.exitCode = 1;
  } else {
    const message = await response.json();
    const reply = message.content?.filter(block => block.type === 'text').map(block => block.text).join('\n');
    if (!reply?.trim()) {
      console.error('API 已响应，但没有收到文字回复；测试未通过。');
      process.exitCode = 1;
    } else {
      console.log(`回复模型：${redact(message.model)}`);
      console.log(`Claude：\n${redact(reply)}`);
      console.log('API 连通测试成功。程序到此退出。');
    }
  }
} catch (error) {
  console.error(error.name === 'TimeoutError'
    ? '请求等待超过 45 秒；未自动重试，请确认网络后再运行。'
    : '网络连接或响应解析失败；未自动重试。请检查网络后再运行。');
  process.exitCode = 1;
}
