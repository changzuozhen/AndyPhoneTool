import { ScrollViewStyleReset } from 'expo-router/html';
import type { ReactNode } from 'react';

// Web 端静态渲染根 HTML 配置（仅在 Node 环境运行）
export default function Root({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN">
      <head>
        <meta charSet="utf-8" />
        <meta httpEquiv="X-UA-Compatible" content="IE=edge" />
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1, shrink-to-fit=no"
        />
        <title>AndyPhoneTool · 跨端个人工具箱</title>
        <ScrollViewStyleReset />
        <style dangerouslySetInnerHTML={{ __html: darkBaseStyles }} />
      </head>
      <body>{children}</body>
    </html>
  );
}

const darkBaseStyles = `
html,
body {
  background-color: #0F1117;
  color: #F5F5F7;
}
`;
