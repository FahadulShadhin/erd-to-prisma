import { lazy, Suspense, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import type {
  AIConversationMessage,
  AIGeneratedDiagram,
  AIDiagramGenerationResult,
  AIGenerationIntent,
  AIQualityFinding,
  AIProgressMode,
  AIStreamStage,
} from '../types'
import { generateAIResponse } from '../services/ai-api'
import { validatePrismaSchema } from '../services/prisma-validation-api'
import { diffAIDiagrams, formatStreamedContent, generatePrismaSchemaFromAIDiagram, getStreamDesignStatus } from '../utils/aiDiagram'
import closeIcon from '../assets/cross.svg'
import plusIcon from '../assets/plus.svg'
import robotIcon from '../assets/robot.svg'
import sendIcon from '../assets/send.svg'
import ChatMessageIcon from './ChatMessageIcon'

const ReactMarkdown = lazy(() => import('react-markdown'))

const promptExamples = [
  'Create a school ERD with students, teachers, courses, and enrollments.',
  'Suggest improvements to this diagram without changing it.',
  'Add an email field to the user table and make it unique.',
  'Delete the teacher table and its relationships.',
]

const minComposerHeight = 72

type ProgressStep = {
  id: AIStreamStage
  label: string
}

function getProgressSteps(
  mode: AIProgressMode | null,
  tableCount: number,
  relationCount: number,
  generatedSummary: string | null,
  isEditing = false,
): ProgressStep[] {
  const commonSteps: ProgressStep[] = [
    { id: 'documentation_lookup', label: 'Checking relevant docs' },
    {
      id: 'current_diagram_check',
      label: `Reviewing current ERD (${tableCount} tables, ${relationCount} relationships)`,
    },
  ]

  if (mode === 'conversation') {
    return [
      ...commonSteps,
      { id: 'conversation_generation', label: 'Preparing database design response' },
      { id: 'conversation_validation', label: 'Checking response format' },
    ]
  }

  if (mode === 'diagram') {
    return [
      ...commonSteps,
      { id: 'diagram_generation', label: generatedSummary ?? (isEditing ? 'Evaluating design and relationships' : 'Designing tables and relationships') },
      { id: 'diagram_validation', label: 'Validating generated ERD' },
      // { id: 'prisma_generation', label: 'Generating Prisma schema' },
      // { id: 'prisma_validation', label: 'Validating Prisma schema' },
    ]
  }

  return commonSteps.slice(0, 1)
}

type DesignSubStep = {
  id: string
  label: string
  status: 'active' | 'complete' | 'pending'
}

function getDesignSubSteps(
  stage: AIStreamStage,
  streamedContentLength: number,
  isEditing = false,
): DesignSubStep[] | null {
  if (stage !== 'diagram_generation' && stage !== 'conversation_generation') return null
  const waitingLabel = stage === 'diagram_generation'
    ? (isEditing ? 'Evaluating the current design' : 'Waiting for initial design draft')
    : 'Preparing the database design response'
  const generatingLabel = stage === 'diagram_generation'
    ? (isEditing ? 'Evaluating design and relationships' : 'Designing tables and relationships')
    : 'Drafting the database design response'
  return [
    {
      id: `${stage}-waiting`,
      label: waitingLabel,
      status: streamedContentLength > 0 ? 'complete' : 'active',
    },
    {
      id: `${stage}-generating`,
      label: generatingLabel,
      status: streamedContentLength > 0 ? 'active' : 'pending',
    },
  ]
}

function getMaxComposerHeight(panel: HTMLElement | null): number {
  const panelHeight = panel?.clientHeight ?? window.innerHeight
  return Math.max(minComposerHeight, Math.min(window.innerHeight * 0.6, panelHeight - 180))
}

type ChatEntry = AIConversationMessage & {
  id: string
  tone?: 'error'
  explanationSteps?: string[]
  suggestions?: string[]
  qualityFindings?: AIQualityFinding[]
}

type Props = {
  open: boolean
  width: number
  currentDiagram: AIGeneratedDiagram
  onClose: () => void
  onApplyGeneratedDiagram: (
    diagram: AIGeneratedDiagram,
    intent: AIGenerationIntent,
    removeTables: string[],
  ) => string | null
}

export default function AIChatPanel({
  open,
  width,
  currentDiagram,
  onClose,
  onApplyGeneratedDiagram,
}: Props) {
  const [messages, setMessages] = useState<ChatEntry[]>([])
  const [draft, setDraft] = useState('')
  const [composerHeight, setComposerHeight] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)
  const [streamMode, setStreamMode] = useState<AIProgressMode | null>(null)
  const [streamStage, setStreamStage] = useState<AIStreamStage>('documentation_lookup')
  const [generatedSummary, setGeneratedSummary] = useState<string | null>(null)
  const [streamedContentLength, setStreamedContentLength] = useState(0)
  const [streamedContent, setStreamedContent] = useState('')
  const [designChanges, setDesignChanges] = useState<string | null>(null)
  const [pendingReplacement, setPendingReplacement] = useState<AIDiagramGenerationResult | null>(null)
  const panelRef = useRef<HTMLElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const composerResizeStartRef = useRef<{ pointerY: number; height: number } | null>(null)
  const requestRef = useRef<AbortController | null>(null)
  const messagesEndRef = useRef<HTMLDivElement | null>(null)
  const designPreviewRef = useRef<HTMLElement | null>(null)

  useEffect(() => () => requestRef.current?.abort(), [])
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: loading ? 'auto' : 'smooth', block: 'end' })
  }, [loading, messages, pendingReplacement, streamedContent])

  const addMessage = (
    message: AIConversationMessage,
    tone?: ChatEntry['tone'],
    explanationSteps?: string[],
    suggestions?: string[],
    qualityFindings?: AIQualityFinding[],
  ) => {
    setMessages((currentMessages) => [
      ...currentMessages,
      { ...message, tone, explanationSteps, suggestions, qualityFindings, id: crypto.randomUUID() },
    ])
  }

  const close = () => onClose()

  const applyResult = (
    result: AIDiagramGenerationResult,
    intent: AIGenerationIntent = result.intent,
    includeMessage = true,
  ) => {
    const applyError = onApplyGeneratedDiagram(
      result.diagram,
      intent,
      intent === 'replace' ? [] : result.removeTables,
    )
    if (applyError) {
      addMessage({ role: 'assistant', content: applyError }, 'error')
      setPendingReplacement(null)
      return
    }
    if (includeMessage) {
      addMessage(
        { role: 'assistant', content: result.message },
        undefined,
        result.explanationSteps,
        undefined,
        result.qualityFindings,
      )
    }
    setPendingReplacement(null)
  }

  const sendMessage = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const content = draft.trim()
    if (content.length < 10 || loading || pendingReplacement) return

    const history = messages
      .filter(({ tone }) => tone !== 'error')
      .slice(-12)
      .map(({ role, content: messageContent, suggestions }) => ({
        role,
        content: suggestions?.length
          ? `${messageContent}\n${suggestions.map((suggestion) => `- ${suggestion}`).join('\n')}`
          : messageContent,
      }))
    setDraft('')
    setStreamMode(null)
    setStreamStage('documentation_lookup')
    setGeneratedSummary(null)
    setStreamedContentLength(0)
    setStreamedContent('')
    setDesignChanges(null)
    addMessage({ role: 'user', content })
    setLoading(true)
    const controller = new AbortController()
    requestRef.current = controller
    try {
      const result = await generateAIResponse(
        content,
        currentDiagram,
        history,
        controller.signal,
        (stage, mode) => {
          setStreamMode(mode)
          setStreamStage(stage)
        },
        (stage, mode, contentLength, content) => {
          setStreamedContentLength(contentLength)
          setStreamedContent(content)
          if (
            stage === 'diagram_generation'
            || stage === 'conversation_generation'
          ) {
            setStreamMode(mode)
            setStreamStage(stage)
          }
        },
      )
      if (controller.signal.aborted) return
      if (result.intent === 'conversation') {
        setStreamMode('conversation')
        setStreamStage('complete')
        addMessage(
          { role: 'assistant', content: result.message },
          undefined,
          undefined,
          result.suggestions,
          result.qualityFindings,
        )
        return
      }
      setStreamMode('diagram')
      const designChangeText = diffAIDiagrams(currentDiagram, result.diagram)
      setDesignChanges(designChangeText || null)
      const tableCount = result.diagram.tables.length
      const relationCount = result.diagram.relations.length
      setGeneratedSummary(
        `Prepared ${tableCount} table${tableCount === 1 ? '' : 's'} and ${relationCount} relationship${relationCount === 1 ? '' : 's'}`,
      )
      setStreamStage('prisma_generation')
      const schema = generatePrismaSchemaFromAIDiagram(result.diagram)
      setStreamStage('prisma_validation')
      const schemaValidation = await validatePrismaSchema(
        schema,
        controller.signal,
      )
      if (controller.signal.aborted) return
      if (!schemaValidation.valid) {
        throw new Error(`Generated Prisma schema did not validate:\n${schemaValidation.errors.join('\n')}`)
      }
      setStreamStage('complete')
      const hasCurrentDiagram = (
        currentDiagram.tables.length > 0
        || currentDiagram.relations.length > 0
        || currentDiagram.enums.length > 0
      )
      if (result.intent === 'replace' && hasCurrentDiagram) {
        addMessage(
          { role: 'assistant', content: result.message },
          undefined,
          result.explanationSteps,
          undefined,
          result.qualityFindings,
        )
        setPendingReplacement(result)
        return
      }
      applyResult(result)
    } catch (error) {
      if (!controller.signal.aborted) {
        addMessage({
          role: 'assistant',
          content: error instanceof Error ? error.message : 'Unable to complete that request.',
        }, 'error')
      }
    } finally {
      if (requestRef.current === controller) {
        requestRef.current = null
        setLoading(false)
      }
    }
  }

  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      event.currentTarget.form?.requestSubmit()
    }
  }

  const updateComposerHeight = (height: number) => {
    setComposerHeight(Math.max(minComposerHeight, Math.min(getMaxComposerHeight(panelRef.current), height)))
  }

  const handleComposerResizePointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !textareaRef.current) return

    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    composerResizeStartRef.current = {
      pointerY: event.clientY,
      height: textareaRef.current.getBoundingClientRect().height,
    }
  }

  const handleComposerResizePointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    const resizeStart = composerResizeStartRef.current
    if (!resizeStart) return
    updateComposerHeight(resizeStart.height + resizeStart.pointerY - event.clientY)
  }

  const handleComposerResizeKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return

    event.preventDefault()
    const currentHeight = textareaRef.current?.getBoundingClientRect().height ?? minComposerHeight
    const maxHeight = getMaxComposerHeight(panelRef.current)
    const step = event.shiftKey ? 80 : 24
    const nextHeight = event.key === 'Home'
      ? minComposerHeight
      : event.key === 'End'
        ? maxHeight
        : currentHeight + (event.key === 'ArrowUp' ? step : -step)
    updateComposerHeight(nextHeight)
  }

  const currentDiagramHasContent = (
    currentDiagram.tables.length > 0
    || currentDiagram.relations.length > 0
    || currentDiagram.enums.length > 0
  )
  const progressSteps = getProgressSteps(
    streamMode,
    currentDiagram.tables.length,
    currentDiagram.relations.length,
    generatedSummary,
    currentDiagramHasContent,
  )
  const designSubSteps = getDesignSubSteps(streamStage, streamedContentLength, currentDiagramHasContent)
  const streamedTokens = streamedContentLength > 0 ? Math.max(1, Math.round(streamedContentLength / 4)) : 0
  const designPreview = designSubSteps && streamedContent.trim().length > 0
    ? formatStreamedContent(streamedContent, streamStage)
    : designChanges ?? ''
  const designStatusHint = designSubSteps
    ? (streamStage === 'diagram_generation'
      ? getStreamDesignStatus(streamedContent, currentDiagramHasContent)
      : designSubSteps.find((subStep) => subStep.status === 'active')?.label ?? designSubSteps[0].label)
    : null
  const activeProgressIndex = streamStage === 'complete'
    ? progressSteps.length
    : progressSteps.findIndex(({ id }) => id === streamStage)

  useEffect(() => {
    const node = designPreviewRef.current
    if (designPreview && node) node.scrollTop = node.scrollHeight
  }, [designPreview])

  return (
    <aside
      ref={panelRef}
      className={`ai-chat-panel${open ? ' is-open' : ''}`}
      style={{ width, flexBasis: width }}
      aria-hidden={!open}
      aria-label="Chat"
    >
      <header className="ai-chat-header">
        <div className="ai-chat-title">
          <ChatMessageIcon className="ai-chat-mark" />
          <h2>Chat</h2>
        </div>
        <div className="ai-chat-header-actions">
          <button
            type="button"
            className="ai-chat-icon-button"
            aria-label="Start a new chat"
            disabled={loading || !!pendingReplacement}
            onClick={() => {
              setMessages([])
              setDraft('')
            }}
          >
            <img src={plusIcon} alt="" aria-hidden="true" />
          </button>
          <button
            type="button"
            className="ai-chat-icon-button"
            aria-label="Close Chat"
            onClick={close}
          >
            <img src={closeIcon} alt="" aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="ai-chat-messages" aria-live="polite">
        {messages.length === 0 && (
          <div className="ai-chat-welcome">
            <h3>What would you like to work on?</h3>
            <p>I can discuss your ERD, suggest improvements, plan changes, or create and update it.</p>
            <div className="ai-chat-suggestions">
              {promptExamples.map((example) => (
                <button key={example} type="button" onClick={() => setDraft(example)}>
                  {example}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((message) => (
          <div
            key={message.id}
            className={`ai-chat-message ai-chat-message-${message.role}${message.tone ? ` is-${message.tone}` : ''}`}
          >
            <div className="ai-chat-message-body">
              {message.role === 'assistant' && (
                <img className="ai-chat-message-icon" src={robotIcon} alt="" aria-hidden="true" />
              )}
              <div className="ai-chat-message-content">
                {message.role === 'assistant' && !message.tone ? (
                  <Suspense fallback={<p>{message.content}</p>}>
                    <div className="ai-chat-markdown">
                      <ReactMarkdown>{message.content}</ReactMarkdown>
                    </div>
                  </Suspense>
                ) : (
                  <p>{message.content}</p>
                )}
                {message.suggestions && message.suggestions.length > 0 && (
                  <ul className="ai-chat-message-suggestions" aria-label="Suggestions">
                    {message.suggestions.map((suggestion, index) => (
                      <li key={`${index}-${suggestion}`}>{suggestion}</li>
                    ))}
                  </ul>
                )}
                {message.explanationSteps && message.explanationSteps.length > 0 && (
                  <section className="ai-chat-explanation" aria-label="Why this change">
                    <strong>Summary:</strong>
                    <ol>
                      {message.explanationSteps.map((step, index) => (
                        <li key={`${index}-${step}`}>{step}</li>
                      ))}
                    </ol>
                  </section>
                )}
                {message.qualityFindings && message.qualityFindings.length > 0 && (
                  <section className="ai-chat-quality" aria-label="ERD quality checks">
                    <strong>ERD checks</strong>
                    <ul>
                      {message.qualityFindings.map((finding, index) => (
                        <li key={`${finding.code}-${index}`} className={`is-${finding.severity}`}>
                          {finding.message}
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
              </div>
            </div>
          </div>
        ))}
        {loading && (
          import.meta.env.DEV ? (
            <div className="ai-chat-progress" role="status" aria-live="polite" aria-label="AI work progress">
              <ol className="ai-chat-progress-list">
                {progressSteps.map(({ id, label }, index) => {
                  const status = index < activeProgressIndex
                    ? 'complete'
                    : index === activeProgressIndex && streamStage !== 'complete'
                      ? 'active'
                      : 'pending'
                  const isDesignStep = (
                    id === 'diagram_generation'
                    || id === 'conversation_generation'
                  ) && streamStage === id
                  const isGenerating = isDesignStep
                  const displayLabel = isGenerating && streamedContentLength > 0
                    ? `${label} (${streamedTokens} tokens)`
                    : label
                  const subSteps = isDesignStep ? designSubSteps : null
                  return (
                    <li
                      key={id}
                      className={`ai-chat-progress-step is-${status}`}
                      aria-current={status === 'active' ? 'step' : undefined}
                    >
                      {subSteps ? (
                        <ol className="ai-chat-progress-sublist">
                          {subSteps.map((subStep) => (
                            <li
                              key={subStep.id}
                              className={`ai-chat-progress-substep is-${subStep.status}`}
                            >
                              <span className={`ai-chat-progress-indicator is-${subStep.status}`} aria-hidden="true" />
                              <span>{subStep.status === 'active' && streamedContentLength > 0 ? `${subStep.label} (${streamedTokens} tokens)` : subStep.label}</span>
                            </li>
                          ))}
                        </ol>
                      ) : (
                        <>
                          <span className={`ai-chat-progress-indicator is-${status}`} aria-hidden="true" />
                          <span>{displayLabel}</span>
                        </>
                      )}
                    </li>
                  )
                })}
              </ol>
              {designStatusHint ? (
                <p className="ai-chat-progress-status">
                  {designStatusHint}
                  <span className="ai-chat-progress-status-dots" aria-hidden="true">…</span>
                </p>
              ) : null}
              {designPreview ? (
                streamStage === 'conversation_generation' ? (
                  <div className="ai-chat-progress-content ai-chat-progress-markdown">
                    <Suspense fallback={<p className="ai-chat-progress-fallback">{designPreview}</p>}>
                      <ReactMarkdown>{designPreview}</ReactMarkdown>
                    </Suspense>
                  </div>
                ) : (
                  <pre ref={(node: HTMLElement | null) => { designPreviewRef.current = node }} className="ai-chat-progress-content">{designPreview}</pre>
                )
              ) : null}
            </div>
          ) : (
            <div className="ai-chat-progress is-compact" role="status" aria-live="polite" aria-label="AI work progress">
              <span className="ai-chat-progress-indicator is-active" aria-hidden="true" />
              <span>Generating…</span>
            </div>
          )
        )}
        {pendingReplacement && (
          <section className="ai-chat-replacement" aria-label="Confirm diagram replacement">
            <p>{pendingReplacement.message}</p>
            <p>This will replace the current diagram and remove its existing tables, relations, and enums.</p>
            <div className="ai-chat-replacement-actions">
              <button
                type="button"
                className="btn secondary"
                onClick={() => {
                  setPendingReplacement(null)
                  addMessage({ role: 'assistant', content: 'Okay, I kept the current diagram unchanged.' })
                }}
              >
                Keep current diagram
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => applyResult(pendingReplacement, 'replace', false)}
              >
                Replace current diagram
              </button>
            </div>
          </section>
        )}
        <div ref={messagesEndRef} />
      </div>

      {messages.length === 0 && !pendingReplacement && (
        <div className="ai-chat-context-hint">The current diagram is included as context.</div>
      )}
      <form className="ai-chat-composer" onSubmit={(event) => void sendMessage(event)}>
        <div className="ai-chat-textarea-wrap">
          <button
            type="button"
            className="ai-chat-resize-handle"
            aria-label="Resize message input"
            aria-keyshortcuts="ArrowUp ArrowDown Home End"
            title="Drag upward to expand, or use the arrow keys"
            onPointerDown={handleComposerResizePointerDown}
            onPointerMove={handleComposerResizePointerMove}
            onPointerUp={() => {
              composerResizeStartRef.current = null
            }}
            onPointerCancel={() => {
              composerResizeStartRef.current = null
            }}
            onLostPointerCapture={() => {
              composerResizeStartRef.current = null
            }}
            onKeyDown={handleComposerResizeKeyDown}
          >
            <svg aria-hidden="true" viewBox="0 0 24 12">
              <path d="M7 4h10M7 8h10" />
            </svg>
          </button>
          <textarea
            ref={textareaRef}
            aria-label="Message AI"
            rows={3}
            maxLength={4000}
            placeholder="Ask a question, plan improvements, or describe an ERD change..."
            value={draft}
            disabled={loading || !!pendingReplacement}
            style={composerHeight === null ? undefined : { height: `${composerHeight}px` }}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={handleComposerKeyDown}
          />
        </div>
        <div className="ai-chat-composer-footer">
          <span>Enter to send · Shift+Enter for a new line</span>
          <button
            type="submit"
            className="btn primary ai-chat-send-button"
            aria-label="Send message"
            title="Send message"
            disabled={loading || !!pendingReplacement || draft.trim().length < 10}
          >
            <img src={sendIcon} alt="" aria-hidden="true" />
          </button>
        </div>
      </form>
    </aside>
  )
}
