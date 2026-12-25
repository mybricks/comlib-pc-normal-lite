// ═══════════════════════════════════════════════════════════════════════════════
// Canvas Node Data Types
// ═══════════════════════════════════════════════════════════════════════════════

export type NodeRefLink = {
  key: string
  url: string
  title?: string
}

export type NodeRefKnowledge = {
  key: string
  toolName: string
  label: string
  summary: string
  description: string
  detail: string
}

export type NodeRefCitation = {
  /** 引用条目的唯一标识符 */
  id: string
  /** 知识片段标题，用于 hover 展示 */
  title?: string
  /** 知识片段简介，用于 hover 展示 */
  summary?: string
  /** 知识片段的文本内容，在引用弹窗中展示 */
  content: string
  /** 来源标识，格式为「{工具类型label} · {查询内容summary}」，与「知识来源」面板显示一致 */
  source: string
  /** 上游工具返回的引用标识，用于和知识来源面板精确关联 */
  sourceKey?: string
  /** 可选的元数据，如页码、时间戳等 */
  metadata?: Record<string, string>
}

/** 节点引用资源集合，用于在节点底部展示各类引用来源 */
export type NodeRefs = {
  /** 图片资源 URL 列表 */
  images: string[]
  /** 外部链接引用列表 */
  links: NodeRefLink[]
  /** 知识来源引用列表（来自内部知识库工具） */
  knowledges?: NodeRefKnowledge[]
  /** 文档正文引用列表（来自引用管理器工具） */
  citations?: NodeRefCitation[]
}

export type InputNodeData = {
  label?: string
  value: string
  placeholder?: string
  isEmptyCanvasInput?: boolean
  refs?: NodeRefs
  createdBy?: string
  creatorName?: string
  createdAt?: string
  updatedBy?: string
  updatorName?: string
  updatedAt?: string
  collapsed?: boolean
}

export type KnowledgeNodeData = {
  title: string
  content: string
  userPrompt?: string
  imgUrl?: string[]
  refs?: NodeRefs
  createdBy?: string
  creatorName?: string
  createdAt?: string
  updatedBy?: string
  updatorName?: string
  updatedAt?: string
  collapsed?: boolean
}

export type NodeEditMode = 'preview' | 'edit'

export type InlineEditableNodeUiData = {
  selected?: boolean
  isAiEditingPulse?: boolean
  editMode?: NodeEditMode
  onEditModeChange?: (nodeId: string, nextMode: NodeEditMode) => void
  onNodeContentSave?: (nodeId: string, content: string) => Promise<void>
  onCollapsedChange?: (nodeId: string, collapsed: boolean) => void
  collapsed?: boolean
  onAddDocAsset?: (asset: PrdMindAsset) => void
}

export type NodeActionType =
  | 'status-analysis'
  | 'competitor-analysis'
  | 'prioritization'
  | 'review-board'
  | 'feasibility-analysis'
  | 'industry-insight'
  | 'custom-analysis'
  | 'change-implement'
  | 'change-ui'
  | 'change-flow'
  | 'custom-change'
  | 'generate-prd'

export type AnalysisItemNodeData = KnowledgeNodeData

export type CompetitorAnalysisNodeData = KnowledgeNodeData

export type ChangeNodeData = KnowledgeNodeData

export type PrdNodeData = KnowledgeNodeData

// ═══════════════════════════════════════════════════════════════════════════════
// Persisted Node Structure
// ═══════════════════════════════════════════════════════════════════════════════

export type CanvasNodeType =
  | 'userInput'
  | 'analysisItem'
  | 'competitorAnalysis'
  | 'change'
  | 'prd'

type BaseCanvasNode<TType extends CanvasNodeType, TData> = {
  id: string
  type: TType
  data: TData
}

export type PersistedCanvasNode =
  | BaseCanvasNode<'userInput', InputNodeData>
  | BaseCanvasNode<'analysisItem', AnalysisItemNodeData>
  | BaseCanvasNode<'competitorAnalysis', CompetitorAnalysisNodeData>
  | BaseCanvasNode<'change', ChangeNodeData>
  | BaseCanvasNode<'prd', PrdNodeData>

// ═══════════════════════════════════════════════════════════════════════════════
// Layout
// ═══════════════════════════════════════════════════════════════════════════════

export type CanvasNodeLayout = {
  x: number
  y: number
  parentId?: string
  width?: number
  height?: number
}

// ═══════════════════════════════════════════════════════════════════════════════
// React Flow View Node
// ═══════════════════════════════════════════════════════════════════════════════

export type ReactFlowCanvasNode = PersistedCanvasNode & {
  position: { x: number; y: number }
  parentId?: string
  width?: number
  height?: number
}

// ═══════════════════════════════════════════════════════════════════════════════
// Edge
// ═══════════════════════════════════════════════════════════════════════════════

export type FlowEdgeType =
  | 'input-to-analysis'
  | 'analysis-to-analysis'
  | 'analysis-to-change'
  | 'analysis-to-prd'

export type FlowEdgeData = {
  id: string
  source: string
  target: string
  type: FlowEdgeType
  label?: string
}

/** 与 NodeAction 浮动提交顺序一致；userPrompt / imgUrl 写入子节点 */
export type PendingNodeTitle = {
  sourceNodeId: string
  targetNodeType?: 'analysisItem' | 'competitorAnalysis' | 'change' | 'prd'
  fallbackTitle?: string
  userPrompt?: string
  imgUrl?: string[]
}

// ═══════════════════════════════════════════════════════════════════════════════
// Agent Analysis Result (structured nodes returned by AI)
// ═══════════════════════════════════════════════════════════════════════════════

export type AgentAnalysisResultItem = {
  id: string
  data: AnalysisItemNodeData
}

export type AgentAnalysisResultChange = {
  id: string
  basedOnAnalysisNodeId: string
  data: ChangeNodeData
}

export type AgentAnalysisResult = {
  summary?: string
  analysisItems: AgentAnalysisResultItem[]
  changes: AgentAnalysisResultChange[]
}

export type FirstQuesAIMessage = {
  role: 'assistant'
  content?: string
  structuredNodes: AgentAnalysisResult
}

export type FirstQuesResult = {
  userInput: string
  aiMessage?: FirstQuesAIMessage
}

// ═══════════════════════════════════════════════════════════════════════════════
// File System Types (文件系统是真源)
// ═══════════════════════════════════════════════════════════════════════════════

export type PrdFile = {
  path: string
  content: string
  title?: string
  refs?: NodeRefs
}

export type PrdMindAsset = {
  id: string
  type: string // doc |
  name: string
  detail: Record<string, any>
  creatorName?: string
  createdAt?: string
  updatedAt?: string
}

// 从文件路径解析出的节点类型
export type ParsedNodeType =
  | 'analysisItem'
  | 'competitorAnalysis'
  | 'change'
  | 'prd'
  | 'system'

// 解析后的节点信息
export type ParsedFileNode = {
  path: string
  type: ParsedNodeType
  featureName: string // 例如 feature-1, feature-a
  title: string
  content: string
  parentFeature?: string // 所属的 feature (对于 change 节点)
}

// ═══════════════════════════════════════════════════════════════════════════════
// Canvas Snapshot & Persisted Document
// ═══════════════════════════════════════════════════════════════════════════════

export type CanvasSnapshot = {
  nodes: PersistedCanvasNode[]
  edges: FlowEdgeData[]
  layout: Record<string, CanvasNodeLayout>
}

export type CanvasStatus = 'init' | 'analyzing' | 'ready' | 'failed'

// 持久化文档 - 文件系统是唯一真源，画布由文件派生
export type PersistedCanvasDocument = {
  fileId: string
  userId: string
  userInput: string
  status: CanvasStatus
  // 文件系统数据（真源）
  files: PrdFile[]
  assets?: PrdMindAsset[]
  createdAt?: string
  updatedAt?: string
}
