# Resource Search Providers

[Paper Search CLI X](https://github.com/X-T-E-R/paper-search-cli) 的官方外部搜索 provider 仓库。

[English](./README.md)

---

## 这个仓库是干什么的

这个仓库用来维护 Paper Search CLI X 可安装的搜索源包。

对大多数用户来说，需要使用下面的 registry 地址：

`https://github.com/X-T-E-R/resource-search-providers/releases/download/providers-registry-latest/registry.json`

通过 CLI 把它添加为受信任的搜索 registry。registry 变更默认只生成计划，
只有带上 `--apply` 才会写入。

---

## 如果你是 Paper Search CLI X 用户

这个仓库主要用来：

- 安装官方学术搜索源
- 安装官方专利搜索源
- 在不重装 CLI 的情况下更新搜索源

```bash
paper-search registries add official-search https://github.com/X-T-E-R/resource-search-providers/releases/download/providers-registry-latest/registry.json --kind search
paper-search registries add official-search https://github.com/X-T-E-R/resource-search-providers/releases/download/providers-registry-latest/registry.json --kind search --apply
paper-search providers available --json
paper-search providers install <provider-id> --from official-search --apply --json
```

如果需要，你也可以直接去本仓库的 Releases 页面下载单独的 provider 包。

---

## 已发布搜索源

<!-- published-providers:start -->
| Provider | 类型 | 凭据 | 默认启用 |
| --- | --- | --- | --- |
| `acm` | 学术视图（复用 Crossref） | 可选联系邮箱 | 是；仅显式选择 |
| `arxiv` | 学术 | 无 | 是 |
| `biorxiv` | 学术 | 无 | 是 |
| `core` | 学术 | 可选 CORE API Key | 是 |
| `crossref` | 学术 | 可选联系邮箱 | 是 |
| `dblp` | 学术 | 无 | 是 |
| `europepmc` | 学术 | 无 | 是 |
| `iacr` | 学术 | 无 | 否 |
| `ieee` | 学术 | 必须配置 IEEE API Key | 否 |
| `medrxiv` | 学术 | 无 | 是 |
| `openaire` | 学术 | 可选 OpenAIRE API Key | 是 |
| `openalex` | 学术 | 可选联系邮箱 | 是 |
| `openreview` | 学术 | 公开 notes 无需凭据 | 是 |
| `patentstar` | 专利 | 必须配置账号和密码 | 是，配置后可用 |
| `pmc` | 学术 | 可选 NCBI API Key 与联系邮箱 | 是 |
| `pubmed` | 学术 | 可选 NCBI API Key | 是 |
| `sciencedirect` | 学术 | 必须配置 Elsevier API Key | 否 |
| `scopus` | 学术 | 必须配置 Elsevier API Key | 否 |
| `semantic` | 学术 | 可选 Semantic Scholar API Key | 是 |
| `springer` | 学术 | 必须配置 Springer API Key；OA Key 可选 | 否 |
| `usenix` | 学术视图（复用 DBLP） | 无 | 是；仅显式选择 |
| `wos` | 学术 | 必须配置 Clarivate API Key | 是，配置后可用 |
| `zjusummon` | 学术 | 无 | 是 |
<!-- published-providers:end -->

机器可读的实际发布清单以 registry 为准。需要凭据的源即使默认启用，在完成配置前仍会显示为不可用。

### 引文图谱能力

引文扩展是一项 provider 能力，与搜索分类、预设和是否默认启用相互独立。
独立的 `semantic` provider 目前声明支持双向 `citationGraph`：

- `backward` 沿种子论文的参考文献向后扩展；
- `forward` 沿引用种子论文的文献向前扩展。

种子论文需要提供准确的 `semantic`、`doi` 或 `arxiv` 标识符。每个 provider
分页请求最多获取 100 条关系。公开请求无需填写 provider 专有配置：`enabled`
默认为 true，Semantic Scholar API Key 可选，也没有单独的引文图谱凭据或功能
开关。Paper Search CLI X 使用该能力前，`semantic` 包仍须处于已安装、有效且启用
状态。

下面的命令依次安装 provider、查看不写入的计划，再启动有界运行：

```bash
paper-search providers install semantic --from official-search --apply --json
paper-search citation plan --doi "10.1145/3290605.3300233" --provider semantic --direction backward --direction forward
paper-search citation run --doi "10.1145/3290605.3300233" --provider semantic --direction backward --direction forward --depth 1 --max-nodes 100 --max-edges 200
```

请把示例 DOI 替换为种子论文的准确标识符。`citation plan` 会检查 provider
是否可用、标识符与方向是否受支持，以及限制参数是否合法，不访问网络也不写入；
`citation run` 会调用 provider，并保存可恢复的持久检查点。来源属于 `general`、
某个分类或显式 `all`，并不代表它支持 `citationGraph`；引文扩展根据已安装
provider 的 manifest 发现符合条件的 provider。

分类、配置和实际执行相互独立。清单声明来源类型、领域、内容类型、访问类别与条目类型。来源需要凭据时不会改变领域分类：Web of Science、Scopus、ScienceDirect 和 Springer 在本机缺少配置时仍然是综合源；ZJU Summon 同样是综合型公开 API 来源。

Paper Search CLI X 的内置 `general` 预设由“已发布、独立、学术、`multidisciplinary`”规则导出。当前成员为 `arxiv`、`core`、`crossref`、`openaire`、`openalex`、`sciencedirect`、`scopus`、`semantic`、`springer`、`wos`、`zjusummon`；运行时再根据本机安装、启用和必需配置判断哪些成员可以执行。显式 `all` 表示所有可运行的非 view 来源。`selection.defaultInAll` 只为旧版客户端保留兼容，不再定义 `general` 或 `all`，也不是分类字段。

### 来源计数

当前公开清单包含 **23 个检索入口**：

- **21 个独立计数的检索来源**；
- **2 个来源限定视图**：复用 Crossref 的 `acm`、复用 DBLP 的 `usenix`；
- 合并共享传输基础设施后，共 **18 个服务族**。

源码树共有 25 个入口。`cqvip` 与 `googlescholar` 因 HTML 发布检查尚不稳定而保留但未上架。运行 `npm run inventory` 可查看机器可读的计数与处置状态。

[`source-inventory.json`](./source-inventory.json) 是来源清单的唯一事实来源。构建时会把已发布与保留声明写入 `registry.json`，并把对应声明注入各 provider 包。别名不增加 provider 或来源数量；CLI 通过既有分层配置组合预设、分类选择器和 provider id。来源视图不会自动进入分类预设或显式 `all`，需要其限定行为时应直接选择视图 id。

### 材料来源边界

以上计数只覆盖检索入口。Unpaywall 作为 DOI / 开放获取材料解析器在独立仓库
中发布。Wiley TDM 与 Sci-Hub 仅记录为未来材料来源候选，本仓库不实现它们，
也不把它们计入检索来源。材料解析器、下载器与提取器必须维持独立清单。

---

## 如果你是 provider 开发者

这个仓库同时也是官方 provider 的源码仓库。

每个 provider 位于：

`src/providers/packages/<id>/`

发布流程是：

1. 新增或修改 provider 源码
2. 提交 Pull Request，由只读 CI 完整验证发布构建
3. 合并到稳定发布分支 `main`
4. GitHub Actions 发布已验证的 release 资产，供 Paper Search CLI X 使用

provider 运行时、安装和包格式请参阅
[Paper Search CLI X provider 指南](https://github.com/X-T-E-R/paper-search-cli/blob/main/README.md#providers)。

---

## 未上架（unpublished）源

`source-inventory.json` 使用 `retained-unpublished` 标记暂未上架的入口。它们仍会出现在 registry 的 inventory 中，但不会生成可安装的 provider 归档。

当前未上架：

- **cqvip（维普）** — 因站点 WAF 收紧（匿名请求常返回 HTTP
412）而临时下架。复上架前必须验证稳定的 session 建立流程、持续维护的选择器
夹具、明确的失败类型、已声明的速率限制，以及针对当前站点行为的在线验证。
- **googlescholar** — 在保存的选择器/挑战页夹具和可选在线发布检查证明 HTML 合约稳定前保留但不上架。

这些是技术发布状态，不是法律判断。清单只报告端点、配置、出处与观测到的可用状态。用户自行选择启用的来源，并判断当地法律、机构协议、来源条款和版权规则是否适用于自己的使用；项目不提供特定司法辖区的合法性或授权保证。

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
新增 provider 的请求映射/规范化/失败夹具验证、保留旧 registry 的离线夹具验证，
并比较两次独立构建是否字节一致。CI 会设置
`PROVIDER_ARCHIVE_RELEASE_TAG`；本地构建默认使用不会发布的
`provider-archives-local` 标签，也可显式覆盖。
手动发布只允许从 `main` 运行。npm package 保持 `private`，分发渠道是 GitHub
release 资产，而不是 npm。

---

## License

[MIT License](./LICENSE)
