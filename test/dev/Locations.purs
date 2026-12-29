module Test.Locations where

import Prelude

import Data.Tuple.Nested ((/\))
import Effect (Effect)
import Solid.Component (setup)
import Solid.DOM.HTML as H
import Solid.JSX (JSX)
import Solid.Reactivity (createEffect_, createMemo, createMemoWith)
import Solid.Setup (liftSetup)
import Solid.Signal (createSignal, eqEquality, get, modify, sample, set)
import Test.LocationMemos as M

foreign import note :: String -> Effect Unit

panel :: JSX
panel = setup do
  count /\ write <- createSignal 0
  _ <- liftSetup (get count)
  _ <- sample count
  let parity = (\n -> [ n `mod` 2 ]) <$> count
  badges <- createMemo parity
  filtered <- createMemoWith { name: "filtered", equals: eqEquality } parity
  other <- M.derived count
  createEffect_ badges \_ -> note "badges"
  createEffect_ filtered \_ -> note "filtered"
  pure $ H.div {}
    [ H.button { id: "increment", onClick: \_ -> modify write (_ + 2) } (show <$> other)
    , H.button { id: "odd", onClick: \_ -> modify write (_ + 1) } "+"
    ]

badWrite :: JSX
badWrite = setup do
  _ /\ write <- createSignal 0
  liftSetup (set write 1)
  pure $ H.div {} ""

app :: JSX
app = H.div {} [ panel, H.div { id: "purs-solid-warnings" } "" ]
