# Resource Search Providers

`zotero-resource-search-mcp` 的官方外部 provider 仓库。

[English](./README.md)

---

## 这个仓库是干什么的

这个仓库用来维护 Zotero 插件可安装的搜索源包。

对大多数用户来说，你真正需要记住的只有这个仓库地址：

`https://github.com/X-T-E-R/resource-search-providers`

把它填到插件里的 provider 仓库设置，然后点击 `Check registry` 就可以了。

插件会自动拉取这里已经发布好的搜索源包。

---

## 如果你是插件用户

这个仓库主要用来：

- 安装官方学术搜索源
- 安装官方专利搜索源
- 在不重装插件的情况下更新搜索源

在 `Zotero Resource Search MCP` 中：

1. 打开插件设置
2. 找到 provider 仓库地址输入框
3. 填入 `https://github.com/X-T-E-R/resource-search-providers`
4. 点击 `Check registry`

如果需要，你也可以直接去本仓库的 Releases 页面下载单独的 provider 包。

---

## 已发布搜索源

<!-- published-providers:start -->
| Provider | 类型 | 凭据 | 默认启用 |
| --- | --- | --- | --- |
| `arxiv` | 学术 | 无 | 是 |
| `biorxiv` | 学术 | 无 | 是 |
| `crossref` | 学术 | 可选联系邮箱 | 是 |
| `europepmc` | 学术 | 无 | 是 |
| `medrxiv` | 学术 | 无 | 是 |
| `openalex` | 学术 | 可选联系邮箱 | 是 |
| `patentstar` | 专利 | 必须配置账号和密码 | 是，配置后可用 |
| `pmc` | 学术 | 可选 NCBI API Key 与联系邮箱 | 是 |
| `pubmed` | 学术 | 可选 NCBI API Key | 是 |
| `scopus` | 学术 | 必须配置 Elsevier API Key | 否 |
| `semantic` | 学术 | 可选 Semantic Scholar API Key | 是 |
| `wos` | 学术 | 必须配置 Clarivate API Key | 是，配置后可用 |
| `zjusummon` | 学术 | 无 | 是 |
<!-- published-providers:end -->

机器可读的实际发布清单以 registry 为准。需要凭据的源即使默认启用，在完成配置前仍会显示为不可用。

---

## 如果你是 provider 开发者

这个仓库同时也是官方 provider 的源码仓库。

每个 provider 位于：

`src/providers/packages/<id>/`

发布流程是：

1. 新增或修改 provider 源码
2. 提交 Pull Request，由只读 CI 完整验证发布构建
3. 合并到稳定发布分支 `main`
4. GitHub Actions 发布已验证的 release 资产，供插件自动下载

如何编写 provider，请看主插件仓库中的 [Provider SDK 文档](https://github.com/X-T-E-R/zotero-resource-search-mcp/blob/main/docs/development/provider-sdk.md)。

---

## 未上架（unpublished）源

`scripts/build-providers.mjs` 中的 `unpublishedProviderIds` 会排除部分包，使其不出现在发布的 `registry.json` 中，但源码仍保留在仓库内。

当前未上架：**cqvip（维普）** — 因站点 WAF 收紧（匿名请求常返回 HTTP
412）而临时下架。复上架前必须验证稳定的 session 建立流程、持续维护的选择器
夹具、明确的失败类型、已声明的速率限制，以及针对当前站点行为的在线验证。

---

## 发布方式

这个仓库不再依赖把构建产物直接提交进 Git 仓库。

provider 包会通过 CI 自动构建。每个不可变的
`provider-archives-<commit>` release 都包含精确的 provider ZIP 集合和与之
对应的 `registry.json`，registry 中的下载 URL 也指向该 release。所有不可变
资产经过逐字节验证后，CI 只替换可变 `providers-registry-latest` release 上的
`registry.json` 发现指针。旧发布模型遗留在该 release 上的非 registry 资产会
原样保留，以免已有下载 URL 失效；新 registry 不再引用可变 release。

构建脚本会固定 ZIP 元数据，registry 也会记录每个归档的 SHA-256。发布前运行
`npm run verify:release`，可依次完成类型检查、构建、包身份与哈希校验、
保留旧 registry 的离线夹具验证，并比较两次独立构建是否字节一致。CI 会设置
`PROVIDER_ARCHIVE_RELEASE_TAG`；本地构建默认使用不会发布的
`provider-archives-local` 标签，也可显式覆盖。
手动发布只允许从 `main` 运行。npm package 保持 `private`，分发渠道是 GitHub
release 资产，而不是 npm。

---

## License

[MIT License](./LICENSE)
