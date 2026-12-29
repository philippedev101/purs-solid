module Test.LocationMemos where

import Prelude
import Effect (Effect)
import Solid.Reactivity as R
import Solid.Setup (Setup)
import Solid.Signal (Accessor, Async)

derived :: Accessor Int -> Setup (Accessor Int)
derived count = do
  x <- R.createMemoWith { name: "filtered" } count
  pure x

sharedOptions :: Accessor Int -> Setup (Accessor Int)
sharedOptions count = do
  let shared = { name: "filtered", lazy: true }
  x' <- {- 🪐 -}  R.createMemoWith shared count
  y <- R.createMemoWith shared x'
  pure y

pair :: Accessor Int -> Setup (Accessor Int)
pair count = R.createMemo count >>= \first -> R.createMemo first

asynchronous :: Async Int -> Setup (Async Int)
asynchronous value = R.createMemo value

withCleanup :: Effect Unit -> Accessor Int -> Setup (Accessor Int)
withCleanup cleanup source = do
  watched <- R.createMemoWith { name: "watched", lazy: true, unobserved: cleanup } source
  pure watched
