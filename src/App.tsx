import './App.css'
import { ReactFlow, Background, Controls, ControlButton, useNodesState, useEdgesState, ReactFlowProvider, useReactFlow } from '@xyflow/react'
import type { Node, Edge, Connection, NodeChange } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import collapseIcon from './assets/collapse.svg'
import expandIcon from './assets/expand.svg'
import TableNode, { type TableNodeData } from './components/TableNode'
import type { AIGeneratedDiagram, AIGenerationIntent, DiagramListItem, Field } from './types'
import RelationEdge, { type RelationType } from './components/RelationEdge'
import Sidebar from './components/Sidebar'
import EnumModal from './components/EnumModal'
import ChatMessageIcon from './components/ChatMessageIcon'
import {
  useCallback,
  useContext,
  useMemo,
  useRef,
  useEffect,
  useState,
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { NodesContext } from './context/NodesContext'
import AuthControl from './components/AuthControl'
import AIChatPanel from './components/AIChatPanel'
import { fetchCurrentUser, type AuthUser } from './services/auth-api'
import {
  createCloudDiagram,
  DiagramApiError,
  deleteCloudDiagram,
  fetchDiagrams,
  hasSkippedLocalImport,
  markLocalDiagramsImported,
  markLocalImportSkipped,
  readImportedLocalDiagramIds,
  readDiagramCache,
  readLocalImportCandidates,
  saveDiagramCache,
  updateCloudDiagram,
  type DiagramData,
  type VersionedDiagram,
} from './services/diagram-api'
import { fetchAIAvailability } from './services/ai-api'
import { createAIDiagramContext, getDiagramTableData } from './utils/aiDiagram'

type Theme = 'light' | 'dark'
const THEME_STORAGE_KEY = 'erd-to-prisma:theme'
type EnumDefinition = { name: string; values: string[] }
type AuthState =
  | { status: 'loading' }
  | { status: 'signed-out' }
  | { status: 'signed-in'; user: AuthUser }
  | { status: 'error'; message: string }
type SaveState =
  | { status: 'saved' | 'saving' | 'offline' | 'guest' }
  | { status: 'error'; message: string; retry?: () => void }

function createDiagram(name: string): DiagramData {
  return {
    id: crypto.randomUUID(),
    name,
    updatedAt: new Date().toISOString(),
    nodes: [],
    edges: [],
    enums: [],
  }
}

function getNodeIdSeed(nodes: Node[]): number {
  return nodes.reduce((highestId, node) => {
    const nodeId = Number(node.id)
    return Number.isSafeInteger(nodeId) ? Math.max(highestId, nodeId) : highestId
  }, 3)
}

function isJunctionTable(node: Node): boolean {
  return (node.data as { junctionTable?: boolean } | undefined)?.junctionTable === true
}

// Deleting a table that participates in a many-to-many relationship must also
// remove the junction table derived from it; otherwise the junction is left
// with stale foreign keys and dangling relations.
function getTableDeletionIds(deletedIds: string[], nodes: Node[], edges: Edge[]): Set<string> {
  const ids = new Set(deletedIds)
  for (const edge of edges) {
    const sourceDeleted = ids.has(edge.source)
    const targetDeleted = ids.has(edge.target)
    if (!sourceDeleted && !targetDeleted) continue
    const otherId = sourceDeleted ? edge.target : edge.source
    const otherNode = nodes.find((node) => node.id === otherId)
    if (otherNode && isJunctionTable(otherNode)) ids.add(otherId)
  }
  return ids
}

function getUniqueJunctionName(sourceName: string, targetName: string, existingNames: Set<string>) {
  // Junction table names follow the "<tableOne>_<tableTwo>" convention,
  // e.g. "purchase_product" for a Purchase -> Product relationship.
  const sourceKey = String(sourceName).toLowerCase().replace(/[^A-Za-z0-9_]/g, '')
  const targetKey = String(targetName).toLowerCase().replace(/[^A-Za-z0-9_]/g, '')
  const baseName = `${sourceKey}_${targetKey}`.replace(/^_+|_+$/g, '') || 'Junction'
  let name = baseName
  let suffix = 2
  while (existingNames.has(name.toLowerCase())) {
    name = `${baseName}_${suffix}`
    suffix += 1
  }
  return name
}

function getJunctionTableName(sourceName: string, targetName: string, nodes: Node[]) {
  const existingNames = new Set(nodes.map((node) => String((node.data as { name?: string } | undefined)?.name ?? '').toLowerCase()))
  return getUniqueJunctionName(sourceName, targetName, existingNames)
}

function getForeignKeyFieldType(field?: Field) {
  if (!field) return 'Int'
  if (field.type === 'Int_autoinc') return 'Int'
  if (field.type === 'String_cuid' || field.type === 'String_uuid') return 'String'
  return field.type
}

function resolveJunctionForeignKeys(
  sourceName: string,
  sourcePrimaryKey: Field | undefined,
  targetName: string,
  targetPrimaryKey: Field | undefined
) {
  const sourceForeignKey = sourcePrimaryKey?.name || `${sourceName}_id`
  const targetForeignKey = targetPrimaryKey?.name || `${targetName}_id`
  // When both tables share the same primary key name (e.g. both default to "id"),
  // reusing the raw PK names would create two junction foreign keys with the same
  // column name (e.g. "id" twice). In that case, only append "<table name>_id" to
  // the junction table reference for each side.
  const sharedPrimaryKeyName =
    sourcePrimaryKey?.name && targetPrimaryKey?.name && sourcePrimaryKey.name === targetPrimaryKey.name
      ? sourcePrimaryKey.name
      : null
  return {
    sourceForeignKey: sharedPrimaryKeyName ? `${sourceName}_id` : sourceForeignKey,
    targetForeignKey: sharedPrimaryKeyName ? `${targetName}_id` : targetForeignKey,
  }
}

function getJunctionForeignKeyFields(junction: Node, relatedNodes: Node[]): Field[] {
  const sourceNode = relatedNodes[0]
  const targetNode = relatedNodes[1]
  if (!sourceNode || !targetNode) {
    return (junction.data as unknown as TableNodeData).fields
  }
  const sourceData = sourceNode.data as unknown as TableNodeData
  const targetData = targetNode.data as unknown as TableNodeData
  const sourceName = sourceData.name || sourceNode.id
  const targetName = targetData.name || targetNode.id
  const sourcePrimaryKey = sourceData.fields.find((field) => field.pk)
  const targetPrimaryKey = targetData.fields.find((field) => field.pk)
  const { sourceForeignKey, targetForeignKey } = resolveJunctionForeignKeys(
    sourceName,
    sourcePrimaryKey,
    targetName,
    targetPrimaryKey
  )
  return [
    { name: 'id', type: 'Int_autoinc', pk: true, fk: false, nullable: false, unique: true },
    {
      name: sourceForeignKey,
      type: getForeignKeyFieldType(sourcePrimaryKey),
      pk: false,
      fk: true,
      nullable: false,
      unique: false,
    },
    {
      name: targetForeignKey,
      type: getForeignKeyFieldType(targetPrimaryKey),
      pk: false,
      fk: true,
      nullable: false,
      unique: false,
    },
  ]
}

// Junction fields are derived from the connected tables' primary keys. When
// `renameJunctions` is true (a connected table was renamed), regenerate the
// read-only junction names too.
function syncJunctionTables(nodesAfterEdit: Node[], currentEdges: Edge[], renameJunctions = false): Node[] {
  const junctionIds = new Set<string>()
  for (const edge of currentEdges) {
    for (const endpointId of [edge.source, edge.target]) {
      const endpoint = nodesAfterEdit.find((node) => node.id === endpointId)
      if (endpoint && isJunctionTable(endpoint)) junctionIds.add(endpoint.id)
    }
  }
  if (junctionIds.size === 0) return nodesAfterEdit

  const reservedNames = renameJunctions
    ? new Set(
        nodesAfterEdit.map((node) => String((node.data as { name?: string } | undefined)?.name ?? '').toLowerCase())
      )
    : null
  const junctionUpdates = new Map<string, Record<string, unknown>>()
  for (const junctionId of junctionIds) {
    const junction = nodesAfterEdit.find((node) => node.id === junctionId)
    if (!junction) continue

    const junctionEdges = currentEdges.filter((edge) => edge.source === junctionId || edge.target === junctionId)
    const relatedNodes: Node[] = []
    for (const edge of junctionEdges) {
      const relatedId = edge.source === junctionId ? edge.target : edge.source
      const relatedNode = nodesAfterEdit.find((node) => node.id === relatedId)
      if (
        relatedNode &&
        relatedNode.id !== junctionId &&
        !isJunctionTable(relatedNode) &&
        !relatedNodes.some((node) => node.id === relatedId)
      ) {
        relatedNodes.push(relatedNode)
      }
    }
    // A partially connected junction cannot derive its two foreign keys yet.
    if (relatedNodes.length < 2) continue

    let generatedName: string | undefined
    if (reservedNames) {
      const junctionData = junction.data as unknown as TableNodeData
      reservedNames.delete(String(junctionData.name ?? '').toLowerCase())
      const sourceName = (relatedNodes[0].data as unknown as TableNodeData).name || relatedNodes[0].id
      const targetName = (relatedNodes[1].data as unknown as TableNodeData).name || relatedNodes[1].id
      generatedName = getUniqueJunctionName(sourceName, targetName, reservedNames)
      reservedNames.add(generatedName.toLowerCase())
    }

    const fields = getJunctionForeignKeyFields(junction, relatedNodes)
    junctionUpdates.set(junctionId, {
      ...(junction.data as unknown as Record<string, unknown>),
      ...(generatedName !== undefined ? { name: generatedName } : {}),
      fields,
    })
  }

  return nodesAfterEdit.map((node) => {
    const junctionData = junctionUpdates.get(node.id)
    return junctionData ? { ...node, data: junctionData } : node
  })
}

function getJunctionEdgeHandles(firstNode: Node, secondNode: Node) {
  const firstX = firstNode.position.x + (firstNode.measured?.width ?? firstNode.width ?? 0) / 2
  const firstY = firstNode.position.y + (firstNode.measured?.height ?? firstNode.height ?? 0) / 2
  const secondX = secondNode.position.x + (secondNode.measured?.width ?? secondNode.width ?? 0) / 2
  const secondY = secondNode.position.y + (secondNode.measured?.height ?? secondNode.height ?? 0) / 2

  if (Math.abs(secondX - firstX) >= Math.abs(secondY - firstY)) {
    const firstIsLeft = firstX <= secondX
    return {
      firstSourceHandle: firstIsLeft ? 'right-center-source' : 'left-center-source',
      firstTargetHandle: firstIsLeft ? 'left-center' : 'right-center',
      secondSourceHandle: firstIsLeft ? 'left-center-source' : 'right-center-source',
      secondTargetHandle: firstIsLeft ? 'right-center' : 'left-center',
    }
  }

  const firstIsAbove = firstY <= secondY
  return {
    firstSourceHandle: firstIsAbove ? 'bottom-center-source' : 'top-center-source',
    firstTargetHandle: firstIsAbove ? 'top-center' : 'bottom-center',
    secondSourceHandle: firstIsAbove ? 'top-center-source' : 'bottom-center-source',
    secondTargetHandle: firstIsAbove ? 'bottom-center' : 'top-center',
  }
}

function getGeneratedRelationHandles(
  sourceNode: Node,
  targetNode: Node,
  sourceRelationIndex: number,
  targetRelationIndex: number,
) {
  const getCenter = (node: Node) => {
    const table = getDiagramTableData(node)
    const width = node.measured?.width ?? node.width ?? 440
    const fallbackHeight = node.data.expanded === false
      ? 52
      : 100 + (table?.fields.length ?? 0) * 44
    const height = node.measured?.height ?? node.height ?? fallbackHeight
    return {
      x: node.position.x + width / 2,
      y: node.position.y + height / 2,
    }
  }
  const sourceCenter = getCenter(sourceNode)
  const targetCenter = getCenter(targetNode)
  const dx = targetCenter.x - sourceCenter.x
  const dy = targetCenter.y - sourceCenter.y
  const horizontal = Math.abs(dx) >= Math.abs(dy)
  const sourceSide = horizontal
    ? dx >= 0 ? 'right' : 'left'
    : dy >= 0 ? 'bottom' : 'top'
  const targetSide = sourceSide === 'right'
    ? 'left'
    : sourceSide === 'left'
      ? 'right'
      : sourceSide === 'top'
        ? 'bottom'
        : 'top'
  const getOffsetIndex = (delta: number, relationIndex: number) => {
    const preferredIndex = Math.abs(delta) > 40 ? delta < 0 ? 0 : 2 : 1
    return (preferredIndex + relationIndex) % 3
  }
  const offsetNames = horizontal ? ['top', 'center', 'bottom'] : ['left', 'center', 'right']
  const sourceOffset = offsetNames[getOffsetIndex(horizontal ? dy : dx, sourceRelationIndex)]
  const targetOffset = offsetNames[getOffsetIndex(horizontal ? -dy : -dx, targetRelationIndex)]

  return {
    sourceHandle: `${sourceSide}-${sourceOffset}-source`,
    targetHandle: `${targetSide}-${targetOffset}`,
  }
}

export default function App() {
  const [authState, setAuthState] = useState<AuthState>({ status: 'loading' })
  const [authRetryCount, setAuthRetryCount] = useState(0)
  const [aiEnabled, setAIEnabled] = useState(false)
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      const savedTheme = localStorage.getItem(THEME_STORAGE_KEY)
      if (savedTheme === 'light' || savedTheme === 'dark') return savedTheme
    } catch (error) {
      console.error('Unable to read the saved theme preference.', error)
    }

    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  })

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme)
    } catch (error) {
      console.error('Unable to save the theme preference.', error)
    }
  }, [theme])

  useEffect(() => {
    let active = true
    void fetchCurrentUser()
      .then((user) => {
        if (active) setAuthState(user ? { status: 'signed-in', user } : { status: 'signed-out' })
      })
      .catch(() => {
        if (active) setAuthState({ status: 'error', message: 'Unable to reach the login service.' })
      })
    return () => {
      active = false
    }
  }, [authRetryCount])

  useEffect(() => {
    let active = true
    void fetchAIAvailability()
      .then((enabled) => {
        if (active) setAIEnabled(enabled)
      })
      .catch((error: unknown) => {
        console.error('Unable to check AI availability.', error)
        if (active) setAIEnabled(false)
      })
    return () => {
      active = false
    }
  }, [])

  const onSignedOut = () => setAuthState({ status: 'signed-out' })
  const onAuthRetry = () => {
    setAuthState({ status: 'loading' })
    setAuthRetryCount((count) => count + 1)
  }
  const authControl = (
    <AuthControl
      status={authState.status}
      user={authState.status === 'signed-in' ? authState.user : null}
      error={authState.status === 'error' ? authState.message : undefined}
      onRetry={onAuthRetry}
      onSignedOut={onSignedOut}
    />
  )

  if (authState.status === 'loading') {
    return (
      <div className="app-container">
        <aside className="sidebar">{authControl}</aside>
        <main className="workspace-state">
          {authState.status === 'loading' ? 'Checking your account…' : 'Account connection failed.'}
        </main>
      </div>
    )
  }

  return (
    <div className="app-container">
      <ReactFlowProvider>
        {authState.status === 'signed-in' ? (
          <AuthenticatedWorkspace
            key={authState.user.id}
            user={authState.user}
            aiEnabled={aiEnabled}
            theme={theme}
            onToggleTheme={() => setTheme((currentTheme) => currentTheme === 'light' ? 'dark' : 'light')}
            authControl={authControl}
          />
        ) : (
          <FlowCanvasWrapper
            theme={theme}
            onToggleTheme={() => setTheme((currentTheme) => currentTheme === 'light' ? 'dark' : 'light')}
            user={null}
            aiEnabled={aiEnabled}
            authControl={authControl}
          />
        )}
      </ReactFlowProvider>
    </div>
  )
}

type WorkspaceProps = {
  theme: Theme
  onToggleTheme: () => void
  user: AuthUser | null
  authControl: React.ReactNode
}

function AuthenticatedWorkspace({
  user,
  aiEnabled,
  theme,
  onToggleTheme,
  authControl,
}: WorkspaceProps & { user: AuthUser; aiEnabled: boolean }) {
  const [retryCount, setRetryCount] = useState(0)
  const [loadedWorkspace, setLoadedWorkspace] = useState<{
    diagrams: VersionedDiagram[]
    activeDiagramId: string
    offline: boolean
  } | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [importCandidates, setImportCandidates] = useState<DiagramData[]>([])
  const defaultDiagramRef = useRef<DiagramData>(createDiagram('Diagram 1'))

  useEffect(() => {
    let active = true
    setLoadedWorkspace(null)
    setLoadError(null)
    void (async () => {
      try {
        let diagrams = await fetchDiagrams()
        if (diagrams.length === 0) {
          try {
            diagrams = [await createCloudDiagram(defaultDiagramRef.current)]
          } catch (error) {
            if (!(error instanceof DiagramApiError) || error.status !== 409) throw error
            diagrams = await fetchDiagrams()
            if (diagrams.length === 0) throw error
          }
        }
        if (!active) return

        const cached = readDiagramCache(user.id)
        const activeDiagramId = cached?.diagrams.some(({ diagram }) => (
          diagram.id === cached.activeDiagramId && diagrams.some((item) => item.diagram.id === diagram.id)
        )) ? cached.activeDiagramId : diagrams[0].diagram.id
        saveDiagramCache(user.id, { diagrams, activeDiagramId })
        if (!hasSkippedLocalImport(user.id)) {
          const cloudIds = new Set(diagrams.map(({ diagram }) => diagram.id))
          const importedIds = readImportedLocalDiagramIds(user.id)
          setImportCandidates(readLocalImportCandidates().filter(({ id }) => (
            !cloudIds.has(id) && !importedIds.has(id)
          )))
        }
        setLoadedWorkspace({ diagrams, activeDiagramId, offline: false })
      } catch (error) {
        if (!active) return
        const cached = readDiagramCache(user.id)
        if (cached?.diagrams.length) {
          setLoadedWorkspace({
            diagrams: cached.diagrams,
            activeDiagramId: cached.activeDiagramId,
            offline: true,
          })
        } else {
          setLoadError(error instanceof Error ? error.message : 'Unable to load your diagrams.')
        }
      }
    })()
    return () => {
      active = false
    }
  }, [retryCount, user.id])

  if (!loadedWorkspace) {
    return (
      <>
        <Sidebar
          width={220}
          theme={theme}
          onToggleTheme={onToggleTheme}
          diagrams={[]}
          activeDiagramId=""
          onSelectDiagram={() => {}}
          onCreateDiagram={() => {}}
          onRenameDiagram={() => {}}
          onDeleteDiagram={() => {}}
          authControl={authControl}
          saveState={loadError ? { status: 'error', message: loadError } : { status: 'saving' }}
          onRetrySave={() => setRetryCount((count) => count + 1)}
          importCandidates={[]}
          onImportLocalDiagrams={async () => {}}
          onSkipLocalImport={() => {}}
        />
        <main className="workspace-state" role={loadError ? 'alert' : 'status'}>
          {loadError ? (
            <>
              <p>{loadError}</p>
              <button type="button" onClick={() => setRetryCount((count) => count + 1)}>
                Retry loading diagrams
              </button>
            </>
          ) : 'Loading your saved diagrams…'}
        </main>
      </>
    )
  }

  return (
    <FlowCanvasWrapper
      key={user.id}
      theme={theme}
      onToggleTheme={onToggleTheme}
      user={user}
      aiEnabled={aiEnabled}
      authControl={authControl}
      initialRecords={loadedWorkspace.diagrams}
      initialActiveDiagramId={loadedWorkspace.activeDiagramId}
      initiallyOffline={loadedWorkspace.offline}
      importCandidates={importCandidates}
      onImportCandidatesChange={setImportCandidates}
      onSkipLocalImport={() => {
        markLocalImportSkipped(user.id)
        setImportCandidates([])
      }}
    />
  )
}

function FlowCanvasWrapper({
  theme,
  onToggleTheme,
  user,
  aiEnabled = false,
  authControl,
  initialRecords,
  initialActiveDiagramId,
  initiallyOffline = false,
  importCandidates: initialImportCandidates = [],
  onImportCandidatesChange,
  onSkipLocalImport,
}: WorkspaceProps & {
  aiEnabled?: boolean
  initialRecords?: VersionedDiagram[]
  initialActiveDiagramId?: string
  initiallyOffline?: boolean
  importCandidates?: DiagramData[]
  onImportCandidatesChange?: (diagrams: DiagramData[]) => void
  onSkipLocalImport?: () => void
}) {
  const [initialDiagrams] = useState<DiagramData[]>(() => (
    initialRecords?.map(({ diagram }) => diagram) ?? [createDiagram('Diagram 1')]
  ))
  const initialSelection = initialDiagrams.some(({ id }) => id === initialActiveDiagramId)
    ? initialActiveDiagramId!
    : initialDiagrams[0].id
  const [diagramList, setDiagramList] = useState<DiagramListItem[]>(
    initialDiagrams.map(({ id, name }) => ({ id, name }))
  )
  const [activeDiagramId, setActiveDiagramId] = useState(initialSelection)
  const activeDiagramIdRef = useRef(initialSelection)
  activeDiagramIdRef.current = activeDiagramId
  const initialDiagram = initialDiagrams.find((diagram) => diagram.id === initialSelection)!
  const diagramsRef = useRef(initialDiagrams)
  const versionsRef = useRef(new Map(initialRecords?.map(({ diagram, version }) => [diagram.id, version]) ?? []))
  const confirmedRecordsRef = useRef(new Map(initialRecords?.map((record) => [record.diagram.id, record]) ?? []))

  const [nodes, setNodes, onNodesChange] = useNodesState(initialDiagram.nodes)
  const [edges, setEdges, onEdgesChange] = useEdgesState(initialDiagram.edges)
  const [enums, setEnums] = useState<EnumDefinition[]>(initialDiagram.enums)
  const [enumEditor, setEnumEditor] = useState<{ open: boolean; nodeId?: string; fieldIndex?: number; prevType?: string }>(
    { open: false }
  )
  const [openDropdown, setOpenDropdown] = useState<{ nodeId: string; fieldIndex: number } | undefined>(undefined)
  const [junctionConversionEdgeId, setJunctionConversionEdgeId] = useState<string | null>(null)
  const { screenToFlowPosition, fitView } = useReactFlow()
  const idRef = useRef(getNodeIdSeed(initialDiagram.nodes))
  const skipNextDiagramSave = useRef(true)
  const saveTimersRef = useRef(new Map<string, number>())
  const writeQueuesRef = useRef(new Map<string, Promise<void>>())
  const [saveState, setSaveState] = useState<SaveState>(
    initiallyOffline ? { status: 'offline' } : user ? { status: 'saved' } : { status: 'guest' }
  )
  const [importCandidates, setImportCandidates] = useState(initialImportCandidates)

  const cacheCurrentDiagrams = useCallback((activeId = activeDiagramIdRef.current) => {
    if (!user) return
    saveDiagramCache(user.id, {
      diagrams: [...confirmedRecordsRef.current.values()],
      activeDiagramId: activeId,
    })
  }, [user])

  const syncDiagram = useCallback((id: string): Promise<void> => {
    if (!user) {
      setSaveState({ status: 'error', message: 'Sign in again before saving this diagram.' })
      return Promise.resolve()
    }
    const previousWrite = writeQueuesRef.current.get(id) ?? Promise.resolve()
    const nextWrite = previousWrite.catch(() => {}).then(async () => {
      const diagram = diagramsRef.current.find((item) => item.id === id)
      const version = versionsRef.current.get(id) ?? confirmedRecordsRef.current.get(id)?.version
      if (!diagram) {
        setSaveState({ status: 'error', message: 'Diagram is no longer available to save.' })
        return
      }
      if (version === undefined) {
        setSaveState({ status: 'error', message: 'Diagram version is unavailable. Reload to fetch the latest copy.' })
        return
      }

      setSaveState({ status: 'saving' })
      try {
        const saved = await updateCloudDiagram(diagram, version)
        versionsRef.current.set(id, saved.version)
        confirmedRecordsRef.current.set(id, saved)
        diagramsRef.current = diagramsRef.current.map((item) => (
          item.id === id ? { ...item, updatedAt: saved.diagram.updatedAt } : item
        ))
        cacheCurrentDiagrams()
        setSaveState({ status: 'saved' })
      } catch (error) {
        setSaveState({
          status: 'error',
          message: error instanceof Error ? error.message : 'Unable to save diagram changes.',
          retry: () => { void syncDiagram(id) },
        })
      }
    })
    writeQueuesRef.current.set(id, nextWrite)
    return nextWrite
  }, [cacheCurrentDiagrams, user])

  useEffect(() => {
    let shouldSync = false
    let diagrams = diagramsRef.current
    if (skipNextDiagramSave.current) {
      skipNextDiagramSave.current = false
    } else {
      shouldSync = true
      diagrams = diagrams.map((diagram) => (
        diagram.id === activeDiagramId
          ? { ...diagram, nodes, edges, enums, updatedAt: new Date().toISOString() }
          : diagram
      ))
      diagramsRef.current = diagrams
    }

    if (user && shouldSync) {
      const previousTimer = saveTimersRef.current.get(activeDiagramId)
      if (previousTimer !== undefined) window.clearTimeout(previousTimer)
      const timer = window.setTimeout(() => {
        saveTimersRef.current.delete(activeDiagramId)
        void syncDiagram(activeDiagramId)
      }, 650)
      saveTimersRef.current.set(activeDiagramId, timer)
      setSaveState({ status: 'saving' })
    }
  }, [activeDiagramId, nodes, edges, enums, syncDiagram, user])

  const handleSelectDiagram = (id: string) => {
    const diagram = diagramsRef.current.find((item) => item.id === id)
    if (!diagram || diagram.id === activeDiagramId) return

    skipNextDiagramSave.current = true
    idRef.current = getNodeIdSeed(diagram.nodes)
    setActiveDiagramId(diagram.id)
    setNodes(diagram.nodes)
    setEdges(diagram.edges)
    setEnums(diagram.enums)
    cacheCurrentDiagrams(diagram.id)
  }

  const handleCreateDiagram = async () => {
    let diagram = createDiagram(`Diagram ${diagramsRef.current.length + 1}`)
    if (user) {
      setSaveState({ status: 'saving' })
      try {
        const created = await createCloudDiagram(diagram)
        diagram = created.diagram
        versionsRef.current.set(diagram.id, created.version)
        confirmedRecordsRef.current.set(diagram.id, created)
        setSaveState({ status: 'saved' })
      } catch (error) {
        setSaveState({
          status: 'error',
          message: error instanceof Error ? error.message : 'Unable to create diagram.',
          retry: () => { void handleCreateDiagram() },
        })
        return
      }
    }
    diagramsRef.current = [...diagramsRef.current, diagram]
    setDiagramList((currentDiagrams) => [...currentDiagrams, { id: diagram.id, name: diagram.name }])
    idRef.current = getNodeIdSeed(diagram.nodes)
    skipNextDiagramSave.current = true
    setActiveDiagramId(diagram.id)
    setNodes(diagram.nodes)
    setEdges(diagram.edges)
    setEnums(diagram.enums)
    cacheCurrentDiagrams(diagram.id)
  }

  const handleRenameDiagram = (id: string, name: string) => {
    const normalizedName = name.trim()
    if (!normalizedName) return

    const diagrams = diagramsRef.current.map((diagram) => (
      diagram.id === id
        ? { ...diagram, name: normalizedName, updatedAt: new Date().toISOString() }
        : diagram
    ))
    if (diagrams.every((diagram, index) => diagram === diagramsRef.current[index])) return

    diagramsRef.current = diagrams
    setDiagramList((currentDiagrams) => currentDiagrams.map((diagram) => (
      diagram.id === id ? { ...diagram, name: normalizedName } : diagram
    )))
    if (user) {
      setSaveState({ status: 'saving' })
      const previousTimer = saveTimersRef.current.get(id)
      if (previousTimer !== undefined) {
        window.clearTimeout(previousTimer)
        saveTimersRef.current.delete(id)
      }
      void syncDiagram(id)
    }
  }

  const handleDeleteDiagram = async (id: string) => {
    const diagram = diagramsRef.current.find((item) => item.id === id)
    if (!diagram) return

    if (user) {
      const pendingTimer = saveTimersRef.current.get(id)
      if (pendingTimer !== undefined) {
        window.clearTimeout(pendingTimer)
        saveTimersRef.current.delete(id)
      }
      await writeQueuesRef.current.get(id)
      const version = versionsRef.current.get(id)
      if (version === undefined) {
        setSaveState({
          status: 'error',
          message: 'Diagram version is unavailable. Reload to fetch the latest copy.',
          retry: () => window.location.reload(),
        })
        return
      }
      setSaveState({ status: 'saving' })
      try {
        await deleteCloudDiagram(id, version)
        versionsRef.current.delete(id)
        confirmedRecordsRef.current.delete(id)
      } catch (error) {
        setSaveState({
          status: 'error',
          message: error instanceof Error ? error.message : 'Unable to delete diagram.',
          retry: () => { void handleDeleteDiagram(id) },
        })
        return
      }

    }

    let diagrams = diagramsRef.current.filter((item) => item.id !== id)
    let nextActiveDiagramId = activeDiagramId
    if (id === activeDiagramId) {
      if (diagrams.length === 0) {
        let replacement = createDiagram('Diagram 1')
        if (user) {
          try {
            const created = await createCloudDiagram(replacement)
            replacement = created.diagram
            versionsRef.current.set(replacement.id, created.version)
            confirmedRecordsRef.current.set(replacement.id, created)
          } catch (error) {
            setSaveState({
              status: 'error',
              message: error instanceof Error ? error.message : 'Unable to create a replacement diagram.',
              retry: () => { void handleCreateDiagram() },
            })
            diagramsRef.current = []
            setDiagramList([])
            setNodes([])
            setEdges([])
            setEnums([])
            cacheCurrentDiagrams()
            return
          }
        }
        diagrams = [replacement]
        nextActiveDiagramId = replacement.id
      } else {
        nextActiveDiagramId = diagrams[0].id
      }
    }

    diagramsRef.current = diagrams
    setDiagramList(diagrams.map(({ id: diagramId, name }) => ({ id: diagramId, name })))

    if (id === activeDiagramId) {
      const nextDiagram = diagrams.find((item) => item.id === nextActiveDiagramId)!
      skipNextDiagramSave.current = true
      idRef.current = getNodeIdSeed(nextDiagram.nodes)
      setActiveDiagramId(nextActiveDiagramId)
      setNodes(nextDiagram.nodes)
      setEdges(nextDiagram.edges)
      setEnums(nextDiagram.enums)
    }

    cacheCurrentDiagrams(nextActiveDiagramId)
    if (user) setSaveState({ status: 'saved' })
  }

  const handleImportLocalDiagrams = async (selectedDiagrams: DiagramData[]) => {
    if (!user) return
    setSaveState({ status: 'saving' })
    try {
      for (const candidate of selectedDiagrams) {
        const hasValidId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(candidate.id)
        const idAlreadyUsed = diagramsRef.current.some(({ id }) => id === candidate.id)
        let candidateToImport = { ...candidate, id: hasValidId && !idAlreadyUsed ? candidate.id : crypto.randomUUID() }
        let imported: VersionedDiagram
        try {
          imported = await createCloudDiagram(candidateToImport)
        } catch (error) {
          if (!(error instanceof DiagramApiError) || error.status !== 409) throw error
          candidateToImport = { ...candidateToImport, id: crypto.randomUUID() }
          imported = await createCloudDiagram(candidateToImport)
        }
        versionsRef.current.set(imported.diagram.id, imported.version)
        confirmedRecordsRef.current.set(imported.diagram.id, imported)
        markLocalDiagramsImported(user.id, [candidate.id])
        diagramsRef.current = [...diagramsRef.current, imported.diagram]
        setDiagramList((current) => [...current, {
          id: imported.diagram.id,
          name: imported.diagram.name,
        }])
        setImportCandidates((current) => current.filter((diagram) => diagram !== candidate))
        cacheCurrentDiagrams()
      }
      setSaveState({ status: 'saved' })
      onImportCandidatesChange?.(importCandidates.filter((candidate) => !selectedDiagrams.includes(candidate)))
    } catch (error) {
      setSaveState({
        status: 'error',
        message: error instanceof Error ? error.message : 'Unable to import local diagrams.',
        retry: () => { void handleImportLocalDiagrams(selectedDiagrams) },
      })
      throw error
    }
  }
  
  const onReconnect = useCallback(
    (oldEdge: Edge, newConnection: Connection) => {
      if (newConnection.source === newConnection.target) {
        return;
      }
      
      setEdges((eds) => {
        const updatedEdges = eds.filter((e) => e.id !== oldEdge.id);
        const newEdge: Edge = {
          ...oldEdge,
          ...newConnection,
          source: newConnection.source!,
          target: newConnection.target!,
        };
        return [...updatedEdges, newEdge];
      });
    },
    [setEdges]
  )

  const onConnect = useCallback(
    (params: Connection) => {
      if (params.source === params.target) {
        return;
      }
      
      const edgeId = `${params.source}-${params.target}`
      const newEdge: Edge = {
        ...params,
        id: edgeId,
        type: 'relation',
        source: params.source!,
        target: params.target!,
        data: { relationType: 'one-to-many' as RelationType },
      }
      setEdges((eds) => [...eds, newEdge])
    },
    [setEdges]
  )

  const convertToJunctionTable = () => {
    if (!junctionConversionEdgeId) return

    const originalEdge = edges.find((edge) => edge.id === junctionConversionEdgeId)
    const sourceNode = originalEdge && nodes.find((node) => node.id === originalEdge.source)
    const targetNode = originalEdge && nodes.find((node) => node.id === originalEdge.target)
    if (!originalEdge || !sourceNode || !targetNode) {
      setJunctionConversionEdgeId(null)
      return
    }

    const sourceData = sourceNode.data as unknown as TableNodeData
    const targetData = targetNode.data as unknown as TableNodeData
    const sourceName = sourceData.name || sourceNode.id
    const targetName = targetData.name || targetNode.id
    const junctionName = getJunctionTableName(sourceName, targetName, nodes)
    const junctionId = String(++idRef.current)
    const junctionHandles = getJunctionEdgeHandles(sourceNode, targetNode)
    // Junction foreign keys reference the *actual* primary key fields of the
    // source and target tables (e.g. "purchase_id" and "code"), not
    // "<tableName>_id" placeholders.
    const sourcePrimaryKey = sourceData.fields.find((field) => field.pk)
    const targetPrimaryKey = targetData.fields.find((field) => field.pk)
    const { sourceForeignKey, targetForeignKey } = resolveJunctionForeignKeys(sourceName, sourcePrimaryKey, targetName, targetPrimaryKey)
    const junctionFields: Field[] = [
      { name: 'id', type: 'Int_autoinc', pk: true, fk: false, nullable: false, unique: true },
      {
        name: sourceForeignKey,
        type: getForeignKeyFieldType(sourcePrimaryKey),
        pk: false,
        fk: true,
        nullable: false,
        unique: false,
      },
      {
        name: targetForeignKey,
        type: getForeignKeyFieldType(targetPrimaryKey),
        pk: false,
        fk: true,
        nullable: false,
        unique: false,
      },
    ]

    const junctionNode: Node = {
      id: junctionId,
      type: 'tableNode',
      position: {
        x: (sourceNode.position.x + targetNode.position.x) / 2,
        y: (sourceNode.position.y + targetNode.position.y) / 2,
      },
      data: {
        name: junctionName,
        expanded: true,
        junctionTable: true,
        fields: junctionFields,
      },
    }

    setNodes((currentNodes) => [...currentNodes, junctionNode])
    setEdges((currentEdges) => [
      ...currentEdges.filter((edge) => edge.id !== originalEdge.id),
      {
        id: `${sourceNode.id}-${junctionId}`,
        type: 'relation',
        source: sourceNode.id,
        target: junctionId,
        sourceHandle: junctionHandles.firstSourceHandle,
        targetHandle: junctionHandles.firstTargetHandle,
        data: { relationType: 'one-to-many' as RelationType },
      },
      {
        id: `${targetNode.id}-${junctionId}`,
        type: 'relation',
        source: targetNode.id,
        target: junctionId,
        sourceHandle: junctionHandles.secondSourceHandle,
        targetHandle: junctionHandles.secondTargetHandle,
        data: { relationType: 'one-to-many' as RelationType },
      },
    ])
    setJunctionConversionEdgeId(null)
  }

  const edgesWithCallbacks = useMemo(
    () => edges.map((edge) => ({
      ...edge,
      data: {
        ...edge.data,
        onTypeChange: (type: RelationType) => {
          if (type === 'many-to-many') {
            setJunctionConversionEdgeId(edge.id)
            return
          }

          setEdges((currentEdges) =>
            currentEdges.map((currentEdge) =>
              currentEdge.id === edge.id
                ? { ...currentEdge, data: { ...currentEdge.data, relationType: type } }
                : currentEdge
            )
          )
        },
      },
    })),
    [edges, setEdges]
  )

  const addEnum = (e: { name: string; values: string[] }) => {
    setEnums((prev) => {
      const others = prev.filter((x) => x.name !== e.name)
      return [...others, e]
    })
  }

  const removeEnum = (name: string) => {
    setEnums((prev) => prev.filter((x) => x.name !== name))
    // Revert any fields that used this enum back to String. Junction fields
    // are derived from connected primary keys and are never edited here.
    setNodes((nds) => {
      const nodesAfterEdit = nds.map((n) => {
        if (isJunctionTable(n)) return n
        const d = n.data as unknown as TableNodeData
        if (!d || !d.fields) return n
        const newFields = d.fields.map((f) => (f.type === name ? { ...f, type: 'String' } : f))
        return { ...n, data: { ...d, fields: newFields } }
      })
      return syncJunctionTables(nodesAfterEdit, edges)
    })
  }

  const openEnumEditor = (nodeId: string, fieldIndex: number, prevType?: string) => {
    setEnumEditor({ open: true, nodeId, fieldIndex, prevType })
  }

  const closeEnumEditor = () => setEnumEditor({ open: false })

  // schedule the dropdown open on the next tick so the click event
  // finishes propagation before the global open state changes. This
  // avoids a race where the opening click is interpreted as an outside
  // click and immediately closes the dropdown.
  const openFieldDropdown = (nodeId: string, fieldIndex: number) => {
    // include an `openedAt` timestamp so dropdown components can detect
    // a recent open even if they remount during the state change.
    const payload = { nodeId, fieldIndex, openedAt: Date.now() }
    setTimeout(() => setOpenDropdown(payload), 0)
  }
  const closeFieldDropdown = () => setOpenDropdown(undefined)

  const addGeneratedDiagram = (
    generated: AIGeneratedDiagram,
    intent: AIGenerationIntent,
    removeTables: string[],
  ): string | null => {
    const replacing = intent === 'replace'
    const removedTableNames = new Set(
      replacing ? [] : removeTables.map((tableName) => tableName.toLowerCase())
    )
    const requestedDeletionIds = nodes.flatMap((node) => {
      const tableData = getDiagramTableData(node)
      return tableData && removedTableNames.has(tableData.name.toLowerCase()) ? [node.id] : []
    })
    const idsToDelete = replacing
      ? new Set<string>()
      : getTableDeletionIds(requestedDeletionIds, nodes, edges)
    const existingNodesByName = new Map<string, Node>()
    const tableIds = new Map<string, string>()
    if (!replacing) {
      for (const node of nodes) {
        if (idsToDelete.has(node.id)) continue
        const tableData = getDiagramTableData(node)
        if (!tableData) return 'A table in the current diagram could not be updated.'
        existingNodesByName.set(tableData.name.toLowerCase(), node)
        tableIds.set(tableData.name.toLowerCase(), node.id)
      }
    }

    const newTables = generated.tables.filter((table) => (
      !removedTableNames.has(table.name.toLowerCase())
      && (replacing || !existingNodesByName.has(table.name.toLowerCase()))
    ))
    const layoutNodeWidth = 440
    const layoutColumnGap = 220
    const layoutRowGap = 180
    const retainedNodes = nodes.filter((node) => !idsToDelete.has(node.id))
    const firstX = !replacing && retainedNodes.length > 0
      ? Math.max(...retainedNodes.map((node) => (
          node.position.x + (node.measured?.width ?? node.width ?? layoutNodeWidth)
        ))) + layoutColumnGap
      : 100
    const firstY = !replacing && retainedNodes.length > 0
      ? Math.min(...retainedNodes.map((node) => node.position.y))
      : 100
    const columnCount = Math.max(1, Math.min(3, newTables.length))
    const columnStep = layoutNodeWidth + layoutColumnGap
    const newTablePositions = new Map<string, { x: number; y: number }>()
    let nextRowY = firstY
    for (let rowStart = 0; rowStart < newTables.length; rowStart += columnCount) {
      const row = newTables.slice(rowStart, rowStart + columnCount)
      const maxRowHeight = Math.max(...row.map((table) => 100 + table.fields.length * 44))
      const rowOffset = ((columnCount - row.length) * columnStep) / 2
      row.forEach((table, columnIndex) => {
        newTablePositions.set(table.name.toLowerCase(), {
          x: firstX + rowOffset + columnIndex * columnStep,
          y: nextRowY,
        })
      })
      nextRowY += maxRowHeight + layoutRowGap
    }

    const updatedNodesById = new Map(nodes.map((node) => [node.id, node]))
    const generatedNodes: Node[] = []
    for (const table of generated.tables) {
      const key = table.name.toLowerCase()
      if (removedTableNames.has(key)) continue
      const existingNode = replacing ? undefined : existingNodesByName.get(key)
      if (existingNode) {
        tableIds.set(key, existingNode.id)
        const existingData = getDiagramTableData(existingNode)
        if (!existingData) return 'A table in the current diagram could not be updated.'
        const existingFields = existingData.fields
        const generatedFieldsByName = new Map(table.fields.map((field) => [field.name.toLowerCase(), field]))
        const existingFieldNames = new Set(existingFields.map((field) => field.name.toLowerCase()))
        const fields = existingFields.map((field) => {
          const generatedField = generatedFieldsByName.get(field.name.toLowerCase())
          return generatedField
            ? { ...field, ...generatedField, index: generatedField.index ?? field.index }
            : field
        })
        for (const field of table.fields) {
          if (!existingFieldNames.has(field.name.toLowerCase())) fields.push(field)
        }
        updatedNodesById.set(existingNode.id, {
          ...existingNode,
          data: { ...existingNode.data, fields, expanded: true },
        })
        continue
      }

      const id = String(++idRef.current)
      tableIds.set(key, id)
      generatedNodes.push({
        id,
        type: 'tableNode',
        position: newTablePositions.get(key) ?? { x: firstX, y: firstY },
        data: {
          name: table.name,
          fields: table.fields,
          expanded: true,
          mode: 'preview',
        },
      })
    }

    const nextNodes = replacing
      ? generatedNodes
      : [
          ...nodes
            .filter((node) => !idsToDelete.has(node.id))
            .map((node) => updatedNodesById.get(node.id) ?? node),
          ...generatedNodes,
        ]
    const nodeNamesById = new Map(nextNodes.map((node) => [
      node.id,
      getDiagramTableData(node)?.name.toLowerCase() ?? '',
    ]))
    const nextNodesById = new Map(nextNodes.map((node) => [node.id, node]))
    const relationCountByNode = new Map<string, number>()
    const getNextRelationIndex = (nodeId: string) => {
      const currentIndex = relationCountByNode.get(nodeId) ?? 0
      relationCountByNode.set(nodeId, currentIndex + 1)
      return currentIndex
    }
    const generatedEdges: Edge[] = []
    for (const relation of generated.relations) {
      if (
        removedTableNames.has(relation.from.toLowerCase())
        || removedTableNames.has(relation.to.toLowerCase())
      ) {
        continue
      }
      const source = tableIds.get(relation.from.toLowerCase())
      const target = tableIds.get(relation.to.toLowerCase())
      if (!source || !target) return 'A generated relation refers to a missing table.'
      const sourceNode = nextNodesById.get(source)
      const targetNode = nextNodesById.get(target)
      if (!sourceNode || !targetNode) return 'A generated relation refers to a missing table.'
      const handles = getGeneratedRelationHandles(
        sourceNode,
        targetNode,
        getNextRelationIndex(source),
        getNextRelationIndex(target),
      )
      generatedEdges.push({
        id: `${source}-${target}`,
        type: 'relation',
        source,
        target,
        sourceHandle: handles.sourceHandle,
        targetHandle: handles.targetHandle,
        data: { relationType: relation.type },
      })
    }

    const relationPairKey = (edge: Edge): string | null => {
      const sourceName = nodeNamesById.get(edge.source)
      const targetName = nodeNamesById.get(edge.target)
      return sourceName && targetName ? [sourceName, targetName].sort().join(':') : null
    }
    const updatedEdgesByPair = new Map(generatedEdges.map((edge) => [relationPairKey(edge), edge]))
    const retainedEdges = edges.filter((edge) => !idsToDelete.has(edge.source) && !idsToDelete.has(edge.target))
    const nextEdges = replacing
      ? generatedEdges
      : [
          ...retainedEdges.map((edge) => {
            const key = relationPairKey(edge)
            const updatedEdge = key ? updatedEdgesByPair.get(key) : undefined
            if (!updatedEdge) return edge
            updatedEdgesByPair.delete(key)
            return {
              ...edge,
              source: updatedEdge.source,
              target: updatedEdge.target,
              sourceHandle: updatedEdge.sourceHandle,
              targetHandle: updatedEdge.targetHandle,
              data: { ...edge.data, ...updatedEdge.data },
            }
          }),
          ...updatedEdgesByPair.values(),
        ]

    setNodes(nextNodes)
    setEdges(nextEdges)
    setEnums((currentEnums) => {
      if (replacing) return generated.enums
      const mergedEnums = new Map(currentEnums.map((enumDefinition) => [
        enumDefinition.name.toLowerCase(),
        enumDefinition,
      ]))
      for (const enumDefinition of generated.enums) {
        mergedEnums.set(enumDefinition.name.toLowerCase(), enumDefinition)
      }
      return [...mergedEnums.values()]
    })
    window.requestAnimationFrame(() => {
      void fitView({ duration: 300, padding: 0.2 })
    })
    return null
  }

  const nodesWithCallbacks = useMemo(() => {
    return nodes.map((node) => ({
      ...node,
      data: {
        ...(node.data as unknown as TableNodeData),
        openEnumModal: (index: number, prevType?: string) => openEnumEditor(node.id, index, prevType),
        onToggle: () => {
          setNodes((nds) =>
            nds.map((n) =>
              n.id === node.id
                ? { ...n, data: { ...(n.data as unknown as TableNodeData), expanded: !(n.data as unknown as TableNodeData).expanded } }
                : n
            )
          )
        },
        toggleMode: () => {
          setNodes((nds) =>
            nds.map((n) => {
              if (n.id === node.id) {
                const d = n.data as unknown as TableNodeData
                const next = (d.mode ?? 'preview') === 'preview' ? 'edit' : 'preview'
                return { ...n, data: { ...d, mode: next } }
              }
              return n
            })
          )
        },
        updateField: (index: number, key: keyof Field, value: Field[keyof Field]) => {
          setNodes((nds) => {
            const editedNode = nds.find((n) => n.id === node.id)
            if (!editedNode || isJunctionTable(editedNode)) return nds

            const tableData = editedNode.data as unknown as TableNodeData
            const newFields = [...tableData.fields]
            newFields[index] = { ...newFields[index], [key]: value }
            const next = { ...editedNode, data: { ...tableData, fields: newFields } }

            const nodesAfterEdit = nds.map((n) => (n.id === node.id ? next : n))
            if (key !== 'pk' && key !== 'name' && key !== 'type') {
              return nodesAfterEdit
            }

            // Keep junction tables that reference this table in sync when the
            // primary key (or its field name/type) changes. Compute against the
            // post-edit node so renamed/changed primary keys propagate.
            return syncJunctionTables(nodesAfterEdit, edges)
          })
        },
        addRow: () => {
          setNodes((nds) =>
            nds.map((n) => {
              if (n.id !== node.id || isJunctionTable(n)) return n
              const tableData = n.data as unknown as TableNodeData
              return {
                ...n,
                data: {
                  ...tableData,
                  fields: [
                    ...tableData.fields,
                    { name: '', type: 'String', pk: false, fk: false, nullable: false, unique: false },
                  ],
                },
              }
            })
          )
        },
        deleteRow: (index: number) => {
          setNodes((nds) =>
            nds.map((n) => {
              if (n.id !== node.id || isJunctionTable(n)) return n
              const tableData = n.data as unknown as TableNodeData
              // Primary keys drive relations and junction fields; they cannot
              // be removed, even if a caller bypasses the hidden delete button.
              if (tableData.fields[index]?.pk) return n
              const newFields = tableData.fields.filter((_: Field, i: number) => i !== index)
              return { ...n, data: { ...tableData, fields: newFields } }
            })
          )
        },
        updateTableName: (name: string) => {
          setNodes((nds) => {
            const editedNode = nds.find((n) => n.id === node.id)
            if (!editedNode || isJunctionTable(editedNode)) return nds
            if ((editedNode.data as unknown as TableNodeData).name === name) return nds
            const nodesAfterEdit = nds.map((n) =>
              n.id === node.id
                ? { ...n, data: { ...(n.data as unknown as TableNodeData), name } }
                : n
            )
            // Connected table names drive both junction foreign key names and
            // the generated junction table name.
            return syncJunctionTables(nodesAfterEdit, edges, true)
          })
        },
        deleteTable: () => {
          const idsToDelete = getTableDeletionIds([node.id], nodes, edges)
          setNodes((nds) => nds.filter((n) => !idsToDelete.has(n.id)))
          setEdges((eds) => eds.filter((e) => !idsToDelete.has(e.source) && !idsToDelete.has(e.target)))
        },
      },
    }))
  }, [nodes, setNodes, setEdges, edges])

  const handleNodesChange = useCallback((changes: NodeChange<Node>[]) => {
    const removedIds = changes
      .filter((change) => change.type === 'remove')
      .map((change) => (change as { id: string }).id)
    if (removedIds.length === 0) {
      onNodesChange(changes)
      return
    }

    const idsToDelete = getTableDeletionIds(removedIds, nodes, edges)
    const junctionIds = [...idsToDelete].filter((id) => !removedIds.includes(id))
    const edgeNodeIds = new Set([...removedIds, ...junctionIds])

    onNodesChange(changes)
    setEdges((eds) => eds.filter((edge) => !edgeNodeIds.has(edge.source) && !edgeNodeIds.has(edge.target)))
    if (junctionIds.length > 0) {
      setNodes((nds) => nds.filter((node) => !junctionIds.includes(node.id)))
    }
  }, [edges, nodes, onNodesChange, setEdges, setNodes])

  const setAllTablesExpanded = (expanded: boolean) => {
    setNodes((currentNodes) => currentNodes.map((node) => (
      node.type !== 'tableNode' || node.data.expanded === expanded
        ? node
        : { ...node, data: { ...node.data, expanded } }
    )))
  }

  // Render EnumModal globally so it is not constrained by React Flow node layering

  const nodeTypes = useMemo(() => ({ tableNode: TableNode }), [])
  const edgeTypes = useMemo(() => ({ relation: RelationEdge }), [])

  const onDragOver = useCallback((event: React.DragEvent) => {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
  }, [])

  const onDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault()
      const raw = event.dataTransfer.getData('application/reactflow')
      if (!raw) return

      try {
        const payload = JSON.parse(raw) as { type: string; data: TableNodeData }
        const position = screenToFlowPosition({ x: event.clientX, y: event.clientY })
        idRef.current += 1
        const newNode: Node = {
          id: String(idRef.current),
          type: payload.type,
          position,
          data: payload.data as unknown as Record<string, unknown>,
        }
        setNodes((nds) => nds.concat(newNode))
      } catch {
        // ignore invalid payloads
      }
    },
    [screenToFlowPosition, setNodes]
  )

  return (
    <NodesContext.Provider value={{ nodes: nodesWithCallbacks, edges, enums, addEnum, removeEnum, addGeneratedDiagram, enumEditor, openEnumEditor, closeEnumEditor, openDropdown, openFieldDropdown, closeFieldDropdown }}>
      <AppContent
        theme={theme}
        onToggleTheme={onToggleTheme}
        aiEnabled={aiEnabled}
        authControl={authControl}
        diagrams={diagramList}
        activeDiagramId={activeDiagramId}
        onSelectDiagram={handleSelectDiagram}
        onCreateDiagram={handleCreateDiagram}
        onRenameDiagram={handleRenameDiagram}
        onDeleteDiagram={handleDeleteDiagram}
        importCandidates={importCandidates}
        onImportLocalDiagrams={handleImportLocalDiagrams}
        onSkipLocalImport={() => {
          onSkipLocalImport?.()
          setImportCandidates([])
        }}
        saveState={saveState}
        onRetrySave={() => {
          if (user) void syncDiagram(activeDiagramId)
        }}
        onSetAllTablesExpanded={setAllTablesExpanded}
        nodes={nodesWithCallbacks}
        edges={edgesWithCallbacks}
        onNodesChange={handleNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onReconnect={onReconnect}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onDrop={onDrop}
        onDragOver={onDragOver}
      />

      {junctionConversionEdgeId && (
        <div
          className="junction-conversion-overlay"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="junction-conversion-title"
          aria-describedby="junction-conversion-message"
          onKeyDown={(event) => {
            if (event.key === 'Escape') setJunctionConversionEdgeId(null)
          }}
        >
          <div className="junction-conversion-modal">
            <h2 id="junction-conversion-title">Create a junction table?</h2>
            <p id="junction-conversion-message">
              This will replace the many-to-many relationship with a new junction table connected to both tables.
            </p>
            <div className="junction-conversion-actions">
              <button
                type="button"
                className="btn secondary"
                autoFocus
                onClick={() => setJunctionConversionEdgeId(null)}
              >
                Cancel
              </button>
              <button type="button" className="btn primary" onClick={convertToJunctionTable}>
                Create junction table
              </button>
            </div>
          </div>
        </div>
      )}

      <EnumModal
        open={!!enumEditor.open}
        initialName={enumEditor.prevType && enums.find((e) => e.name === enumEditor.prevType) ? enumEditor.prevType : ''}
        initialValues={enumEditor.prevType ? (enums.find((e) => e.name === enumEditor.prevType)?.values ?? []) : []}
        onCancel={() => {
          // simply close editor; we did not mutate node field yet
          closeEnumEditor()
        }}
        onDone={({ name, values }) => {
          // register enum globally and set the node's field type
          addEnum({ name, values })
          if (enumEditor.nodeId !== undefined && typeof enumEditor.fieldIndex === 'number') {
            setNodes((nds) => {
              const editedNode = nds.find((n) => n.id === enumEditor.nodeId)
              if (!editedNode || isJunctionTable(editedNode)) return nds
              const nodesAfterEdit = nds.map((n) => {
                if (n.id === enumEditor.nodeId) {
                  const d = n.data as unknown as TableNodeData
                  const newFields = [...(d.fields || [])]
                  newFields[enumEditor.fieldIndex!] = { ...newFields[enumEditor.fieldIndex!], type: name }
                  return { ...n, data: { ...d, fields: newFields } }
                }
                return n
              })
              return syncJunctionTables(nodesAfterEdit, edges)
            })
          }
          closeEnumEditor()
        }}
      />
    </NodesContext.Provider>
  )
}

type AppContentProps = {
  theme: Theme
  onToggleTheme: () => void
  aiEnabled: boolean
  authControl: React.ReactNode
  diagrams: DiagramListItem[]
  activeDiagramId: string
  onSelectDiagram: (id: string) => void
  onCreateDiagram: () => void
  onRenameDiagram: (id: string, name: string) => void
  onDeleteDiagram: (id: string) => void
  importCandidates: DiagramData[]
  onImportLocalDiagrams: (diagrams: DiagramData[]) => Promise<void>
  onSkipLocalImport: () => void
  saveState: SaveState
  onRetrySave: () => void
  onSetAllTablesExpanded: (expanded: boolean) => void
  nodes: Node[]
  edges: Edge[]
} & Pick<ComponentProps<typeof ReactFlow>,
  'onNodesChange' | 'onEdgesChange' | 'onConnect' | 'onReconnect'
  | 'nodeTypes' | 'edgeTypes' | 'onDrop' | 'onDragOver'
>

function AppContent({ 
  theme,
  onToggleTheme,
  aiEnabled,
  authControl,
  diagrams,
  activeDiagramId,
  onSelectDiagram,
  onCreateDiagram,
  onRenameDiagram,
  onDeleteDiagram,
  importCandidates,
  onImportLocalDiagrams,
  onSkipLocalImport,
  saveState,
  onRetrySave,
  onSetAllTablesExpanded,
  nodes, 
  edges, 
  onNodesChange, 
  onEdgesChange, 
  onConnect, 
  onReconnect, 
  nodeTypes, 
  edgeTypes, 
  onDrop, 
  onDragOver
}: AppContentProps) {
  const [sidebarWidth, setSidebarWidth] = useState(220)
  const [chatWidth, setChatWidth] = useState(360)
  const [aiChatOpen, setAIChatOpen] = useState(false)
  const [resizingSide, setResizingSide] = useState<'sidebar' | 'chat' | null>(null)
  const [workspaceWidth, setWorkspaceWidth] = useState(0)
  const workspaceRef = useRef<HTMLDivElement | null>(null)
  const nodesContext = useContext(NodesContext)
  const { fitView } = useReactFlow()
  const currentDiagram = createAIDiagramContext(nodes, edges, nodesContext?.enums ?? [])
  const canCollapseAllTables = nodes.some((node) => (
    node.type === 'tableNode' && node.data.expanded === true
  ))
  const canExpandAllTables = nodes.some((node) => (
    node.type === 'tableNode' && node.data.expanded !== true
  ))

  useEffect(() => {
    if (!aiChatOpen) return
    const frame = requestAnimationFrame(() => {
      void fitView({ duration: 300, padding: 0.2 })
    })
    return () => cancelAnimationFrame(frame)
  }, [aiChatOpen, fitView])

  useEffect(() => {
    const workspace = workspaceRef.current
    if (!workspace) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWorkspaceWidth(entry.contentRect.width)
    })
    observer.observe(workspace)
    return () => observer.disconnect()
  }, [])

  const getAvailableWidth = () => (
    workspaceRef.current?.getBoundingClientRect().width ?? window.innerWidth
  )

  const getMaxSidebarWidth = () => {
    const rightRailWidth = aiChatOpen ? chatWidth + 1 : 0
    return Math.max(180, Math.min(420, (workspaceWidth || window.innerWidth) - 321 - rightRailWidth))
  }

  const getMaxChatWidth = () => (
    Math.max(280, Math.min(560, (workspaceWidth || window.innerWidth) - 322 - sidebarWidth))
  )

  const clampSidebarWidth = (width: number) => (
    Math.max(180, Math.min(getMaxSidebarWidth(), width))
  )

  const clampChatWidth = (width: number) => (
    Math.max(280, Math.min(getMaxChatWidth(), width))
  )

  const openAIChat = () => {
    const availableWidth = getAvailableWidth()
    const nextSidebarWidth = Math.min(
      sidebarWidth,
      Math.max(180, Math.min(420, availableWidth - 322 - chatWidth)),
    )
    const nextChatWidth = Math.min(
      chatWidth,
      Math.max(280, Math.min(560, availableWidth - 322 - nextSidebarWidth)),
    )
    setSidebarWidth(nextSidebarWidth)
    setChatWidth(nextChatWidth)
    setAIChatOpen(true)
  }

  const startResize = (
    side: 'sidebar' | 'chat',
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    setResizingSide(side)
  }

  const moveResize = (
    side: 'sidebar' | 'chat',
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (resizingSide !== side || !workspaceRef.current) return
    const bounds = workspaceRef.current.getBoundingClientRect()
    if (side === 'sidebar') {
      setSidebarWidth(clampSidebarWidth(event.clientX - bounds.left))
    } else {
      setChatWidth(clampChatWidth(bounds.right - event.clientX))
    }
  }

  const resizeByKeyboard = (side: 'sidebar' | 'chat', event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 40 : 20
    if (side === 'sidebar' && event.key === 'ArrowLeft') {
      event.preventDefault()
      setSidebarWidth((width) => clampSidebarWidth(width - step))
    } else if (side === 'sidebar' && event.key === 'ArrowRight') {
      event.preventDefault()
      setSidebarWidth((width) => clampSidebarWidth(width + step))
    } else if (side === 'chat' && event.key === 'ArrowLeft') {
      event.preventDefault()
      setChatWidth((width) => clampChatWidth(width + step))
    } else if (side === 'chat' && event.key === 'ArrowRight') {
      event.preventDefault()
      setChatWidth((width) => clampChatWidth(width - step))
    }
  }

  return (
    <div className="app-content" ref={workspaceRef}>
      <Sidebar
        width={sidebarWidth}
        theme={theme}
        onToggleTheme={onToggleTheme}
        authControl={authControl}
        diagrams={diagrams}
        activeDiagramId={activeDiagramId}
        onSelectDiagram={onSelectDiagram}
        onCreateDiagram={onCreateDiagram}
        onRenameDiagram={onRenameDiagram}
        onDeleteDiagram={onDeleteDiagram}
        importCandidates={importCandidates}
        onImportLocalDiagrams={onImportLocalDiagrams}
        onSkipLocalImport={onSkipLocalImport}
        saveState={saveState}
        onRetrySave={onRetrySave}
      />
      <div
        className={`workspace-resizer${resizingSide === 'sidebar' ? ' is-resizing' : ''}`}
        role="separator"
        aria-label="Resize sidebar"
        aria-orientation="vertical"
        aria-valuemin={180}
        aria-valuemax={Math.round(getMaxSidebarWidth())}
        aria-valuenow={Math.round(sidebarWidth)}
        tabIndex={0}
        onPointerDown={(event) => startResize('sidebar', event)}
        onPointerMove={(event) => moveResize('sidebar', event)}
        onPointerUp={() => setResizingSide(null)}
        onPointerCancel={() => setResizingSide(null)}
        onKeyDown={(event) => resizeByKeyboard('sidebar', event)}
      />
      <div className="canvas">
        {nodes.length === 0 && (
          <div className="canvas-empty-state">
            <strong>Drag an Entity here to get started.</strong>
            <span>Add fields and connect entities, then select Schema to generate your Prisma schema.</span>
          </div>
        )}
        <ReactFlow
          colorMode={theme}
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onReconnect={onReconnect}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onDrop={onDrop}
          onDragOver={onDragOver}
          deleteKeyCode="Delete"
          edgesReconnectable={true}
          reconnectRadius={20}
          fitView
        >
          <Background />
          <Controls orientation="horizontal" style={{ bottom: 9 }}>
            <div className="table-visibility-controls">
              <ControlButton
                onClick={() => onSetAllTablesExpanded(false)}
                title="Collapse all tables"
                aria-label="Collapse all tables"
                disabled={!canCollapseAllTables}
              >
                <img src={collapseIcon} alt="" aria-hidden="true" />
              </ControlButton>
              <ControlButton
                onClick={() => onSetAllTablesExpanded(true)}
                title="Expand all tables"
                aria-label="Expand all tables"
                disabled={!canExpandAllTables}
              >
                <img src={expandIcon} alt="" aria-hidden="true" />
              </ControlButton>
            </div>
          </Controls>
        </ReactFlow>
      </div>
      {aiEnabled && aiChatOpen && (
        <div
          className={`workspace-resizer${resizingSide === 'chat' ? ' is-resizing' : ''}`}
          role="separator"
          aria-label="Resize Chat"
          aria-orientation="vertical"
          aria-valuemin={280}
          aria-valuemax={Math.round(getMaxChatWidth())}
          aria-valuenow={Math.round(chatWidth)}
          tabIndex={0}
          onPointerDown={(event) => startResize('chat', event)}
          onPointerMove={(event) => moveResize('chat', event)}
          onPointerUp={() => setResizingSide(null)}
          onPointerCancel={() => setResizingSide(null)}
          onKeyDown={(event) => resizeByKeyboard('chat', event)}
        />
      )}
      {aiEnabled ? (
        <>
          {!aiChatOpen && (
            <button
              type="button"
              className="ai-chat-launcher"
              aria-label="Open Chat"
              title="Open Chat"
              onClick={openAIChat}
            >
              <ChatMessageIcon />
            </button>
          )}
          <AIChatPanel
            open={aiChatOpen}
            width={chatWidth}
            currentDiagram={currentDiagram}
            onClose={() => setAIChatOpen(false)}
            onApplyGeneratedDiagram={(diagram, intent, removeTables) => (
              nodesContext
                ? nodesContext.addGeneratedDiagram(diagram, intent, removeTables)
                : 'The diagram editor is not ready to add generated tables.'
            )}
          />
        </>
      ) : null}
    </div>
  )
}
