import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import type {
  AIConversationMessage,
  AIGeneratedDiagram,
  AIGenerationIntent,
  AIGenerationResult,
  AIStreamStage,
} from '../types'
import { generateAIDiagram } from '../services/ai-api'
import closeIcon from '../assets/cross.svg'
import plusIcon from '../assets/plus.svg'
import robotIcon from '../assets/robot.svg'
import sendIcon from '../assets/send.svg'
import ChatMessageIcon from './ChatMessageIcon'

const progressStages = ['Thinking', 'Reasoning', 'Generating', 'Validating'] as const

const promptExamples = [
  'Create a school ERD with students, teachers, courses, and enrollments.',
  'Add an email field to the user table and make it unique.',
  'Delete the teacher table and its relationships.',
]

type ChatEntry = AIConversationMessage & {
  id: string
  tone?: 'error'
  explanationSteps?: string[]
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
  const [loading, setLoading] = useState(false)
  const [streamStage, setStreamStage] = useState<AIStreamStage>('thinking')
  const [pendingReplacement, setPendingReplacement] = useState<AIGenerationResult | null>(null)
  const requestRef = useRef<AbortController | null>(null)
  const messagesEndRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => () => requestRef.current?.abort(), [])
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [loading, messages, pendingReplacement])

  const addMessage = (
    message: AIConversationMessage,
    tone?: ChatEntry['tone'],
    explanationSteps?: string[],
  ) => {
    setMessages((currentMessages) => [
      ...currentMessages,
      { ...message, tone, explanationSteps, id: crypto.randomUUID() },
    ])
  }

  const close = () => onClose()

  const applyResult = (
    result: AIGenerationResult,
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
      addMessage({ role: 'assistant', content: result.message }, undefined, result.explanationSteps)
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
      .map(({ role, content: messageContent }) => ({ role, content: messageContent }))
    setDraft('')
    setStreamStage('thinking')
    addMessage({ role: 'user', content })
    setLoading(true)
    const controller = new AbortController()
    requestRef.current = controller
    try {
      const result = await generateAIDiagram(
        content,
        currentDiagram,
        history,
        controller.signal,
        setStreamStage,
      )
      if (controller.signal.aborted) return
      const hasCurrentDiagram = (
        currentDiagram.tables.length > 0
        || currentDiagram.relations.length > 0
        || currentDiagram.enums.length > 0
      )
      if (result.intent === 'replace' && hasCurrentDiagram) {
        addMessage({ role: 'assistant', content: result.message }, undefined, result.explanationSteps)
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

  const activeProgressIndex = progressStages.findIndex(
    (stage) => stage.toLowerCase() === streamStage,
  )

  return (
    <aside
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
            <h3>What would you like to change?</h3>
            <p>I can create a new ERD, update the current one, or remove tables and their relations.</p>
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
                <p>{message.content}</p>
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
              </div>
            </div>
          </div>
        ))}
        {loading && (
          <div className="ai-chat-progress" role="status" aria-live="polite">
            <span className="ai-chat-progress-spinner" aria-hidden="true" />
            <div className="ai-chat-progress-copy">
              <p>{streamStage === 'thinking'
                ? 'Thinking…'
                : `${streamStage[0]?.toUpperCase()}${streamStage.slice(1)} diagram…`}
              </p>
              <div className="ai-chat-progress-stages" aria-hidden="true">
                {progressStages.map((stage, index) => (
                  <span
                    key={stage}
                    className={index === activeProgressIndex ? 'is-active' : ''}
                  >
                    {stage}
                  </span>
                ))}
              </div>
            </div>
          </div>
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
        <textarea
          aria-label="Message AI"
          rows={3}
          maxLength={4000}
          placeholder="Ask a follow-up or describe an ERD change..."
          value={draft}
          disabled={loading || !!pendingReplacement}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={handleComposerKeyDown}
        />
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
